import {
  CHARACTER_TYPES,
  DEFAULT_CHARACTER_ID,
  DEFAULT_SIM_CONFIG,
  SIM_FPS,
  ZoneClassifier,
  checksum,
  decodeCorrection,
  fromFx,
  parse,
  print,
  shapeForCharacter,
  JOIN_REJECT_MATCH_FULL,
} from '@bpf/shared';
import type { Message, SimConfig, SimState, Zone } from '@bpf/shared';
import { createStage } from '../shared/sim/stage';
import { checkCompat } from './compat';
import { Hud, drawHud } from './hud';
import type { HudContext } from './hud';
import { InputManager } from './input';
import { SnapshotInterpolator } from './interpolator';
import { Renderer, isVisible } from './render';
import type { Ctx2D, PosOverride } from './render';
import { RollbackBuffer } from './rollback';
import { ChecksumReporter, ConnectionMonitor } from './session';
import { TrainingGame } from './training';

/** Default Match_Server endpoint (Task 13.2 listens here). */
export const DEFAULT_SERVER_URL = 'ws://localhost:8090';

export const FRAME_MS = 1000 / SIM_FPS;
/** Max sim steps per animation frame; beyond this the accumulated time is dropped. */
export const MAX_CATCHUP_STEPS = 5;
/** Far characters are drawn this many frames in the past so two snapshots are available. */
export const INTERP_DELAY_FRAMES = 6;
/** Minimum time between correction requests. */
export const CORRECTION_COOLDOWN_MS = 500;

const WS_OPEN = 1;

/** Minimal WebSocket surface, so tests can inject a fake. */
export interface SocketLike {
  binaryType: string;
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: Uint8Array): void;
  close(): void;
}

export interface GameClientOptions {
  url: string;
  name: string;
  /** Character type id sent in Join; omitted uses the server default. */
  character?: number;
  /** Canvas 2D context (also used for the HUD). */
  ctx: Ctx2D & HudContext;
  width: number;
  height: number;
  createSocket: (url: string) => SocketLike;
  input: Pick<InputManager, 'poll'>;
  now: () => number;
  cfg?: SimConfig;
}

type Status = 'connecting' | 'joining' | 'playing' | 'rejected' | 'full';

/** Wires input, rollback, zone sync, session upkeep, the sim core and the renderer (Task 13.1). */
export class GameClient {
  private readonly cfg: SimConfig;
  private readonly renderer: Renderer;
  private readonly stage;
  private readonly interpolator = new SnapshotInterpolator();
  private readonly zones: ZoneClassifier;
  private readonly lastZone = new Map<number, Zone>();
  private readonly reporter: ChecksumReporter;
  private readonly monitor: ConnectionMonitor;

  private socket: SocketLike | null = null;
  private rollback: RollbackBuffer | null = null;
  private hud: Hud | null = null;
  private playerId = -1;
  private status: Status = 'connecting';
  private rw: number;
  private rh: number;
  private acc = 0;
  private lastUpdate: number;
  private lastCorrectionAt = -Infinity;
  private readonly overrides = new Map<number, PosOverride>();

  constructor(private readonly o: GameClientOptions) {
    this.rw = o.width;
    this.rh = o.height;
    this.cfg = o.cfg ?? DEFAULT_SIM_CONFIG;
    this.stage = createStage(this.cfg);
    this.renderer = new Renderer(o.ctx, o.width, o.height);
    this.zones = new ZoneClassifier({
      interactionRadius: this.cfg.interactionRadius,
      hysteresisFrames: this.cfg.hysteresisFrames,
    });
    const send = (m: Message): void => this.send(m);
    this.reporter = new ChecksumReporter(send);
    const t0 = o.now();
    this.lastUpdate = t0;
    this.monitor = new ConnectionMonitor(t0, send, () => this.connect());
  }

  get localId(): number {
    return this.playerId;
  }

  get frame(): number | null {
    return this.rollback ? this.rollback.frame : null;
  }

  get state(): SimState | null {
    return this.rollback ? this.rollback.current : null;
  }

  get connectionStatus(): Status {
    return this.status;
  }

  resize(width: number, height: number): void {
    this.rw = width;
    this.rh = height;
    this.renderer.resize(width, height);
  }

  /** Open (or reopen) the socket and send Join. */
  connect(): void {
    if (this.socket) {
      const old = this.socket;
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      try {
        old.close();
      } catch {
        // already closed
      }
    }
    const s = this.o.createSocket(this.o.url);
    s.binaryType = 'arraybuffer';
    s.onopen = () => {
      this.status = 'joining';
      this.send(this.o.character === undefined ? { t: 'Join', name: this.o.name } : { t: 'Join', name: this.o.name, character: this.o.character });
    };
    s.onmessage = (e) => {
      if (e.data instanceof ArrayBuffer) this.onData(new Uint8Array(e.data));
      else if (e.data instanceof Uint8Array) this.onData(e.data);
    };
    s.onclose = () => {
      // The ConnectionMonitor declares loss after 5 s and drives reconnects.
    };
    s.onerror = () => {};
    this.socket = s;
  }

  private send(msg: Message): void {
    const s = this.socket;
    if (!s || s.readyState !== WS_OPEN) return;
    try {
      s.send(print(msg));
    } catch {
      // Out-of-range values or a closing socket: drop the message.
    }
  }

  private onData(buf: Uint8Array): void {
    const r = parse(buf);
    if (!r.ok) return;
    const now = this.o.now();
    this.monitor.onMessage(r.msg, now);
    this.onMessage(r.msg, now);
  }

  /** Handle a parsed server message. */
  onMessage(msg: Message, now: number = this.o.now()): void {
    switch (msg.t) {
      case 'JoinAccepted':
        this.playerId = msg.playerId;
        this.hud = new Hud(msg.playerId);
        this.status = 'playing';
        // No state is sent on a fresh join; ask for the authoritative state.
        this.requestCorrection(msg.frame, 0xffffffff, now);
        break;
      case 'JoinRejected':
        this.status = msg.reason === JOIN_REJECT_MATCH_FULL ? 'full' : 'rejected';
        break;
      case 'Correction':
        this.applyCorrection(msg);
        break;
      case 'Input':
        this.onRemoteInput(msg, now);
        break;
      case 'Snapshot':
        for (const e of msg.entities) {
          if (e.id === this.playerId) continue;
          if (this.rollback && !this.indexOf(e.id, this.rollback.current)) {
            this.requestCorrection(this.rollback.frame, this.badChecksum(), now);
            continue;
          }
          this.interpolator.push(e.id, msg.frame, e.x * 65536, e.y * 65536);
        }
        break;
      case 'PlayerLeft':
        this.interpolator.remove(msg.playerId);
        this.lastZone.delete(msg.playerId);
        if (this.rollback) this.requestCorrection(this.rollback.frame, this.badChecksum(), now);
        break;
      default:
        break;
    }
  }

  private indexOf(id: number, s: SimState): number {
    return s.characters.findIndex((c) => c.id === id);
  }

  private onRemoteInput(msg: Extract<Message, { t: 'Input' }>, now: number): void {
    const rb = this.rollback;
    if (!rb || msg.playerId === this.playerId) return;
    const idx = this.indexOf(msg.playerId, rb.current);
    if (idx < 0) {
      this.requestCorrection(rb.frame, this.badChecksum(), now);
      return;
    }
    const t0 = this.o.now();
    const res = rb.addInput(idx, msg.frame, { buttons: msg.buttons, moveX: msg.moveX, moveY: msg.moveY });
    const overran = this.o.now() - t0 > FRAME_MS;
    if (res === 'stale' || overran) this.requestCorrection(rb.frame, this.badChecksum(), now);
  }

  private applyCorrection(msg: Extract<Message, { t: 'Correction' }>): void {
    if (this.rollback) {
      if (!this.rollback.applyCorrection(msg)) return;
    } else {
      try {
        this.rollback = new RollbackBuffer(decodeCorrection(msg), this.cfg);
      } catch (e) {
        if (e instanceof RangeError) return;
        throw e;
      }
    }
    this.zones.reset();
    this.lastZone.clear();
    this.overrides.clear();
  }

  /**
   * Ask for authoritative state. The wire protocol has no dedicated request message, so
   * the client reports a checksum that cannot match; the arbiter answers with a Correction
   * (Req 8.6, 8.8).
   */
  private requestCorrection(frame: number, value: number, now: number): void {
    if (now - this.lastCorrectionAt < CORRECTION_COOLDOWN_MS) return;
    this.lastCorrectionAt = now;
    this.send({ t: 'Checksum', frame: frame >>> 0, value: value >>> 0 });
  }

  private badChecksum(): number {
    return this.rollback ? (checksum(this.rollback.current) ^ 0xffffffff) >>> 0 : 0xffffffff;
  }

  /** Advance by wall-clock time: fixed 60 Hz steps with capped catch-up, then render. */
  update(nowMs: number = this.o.now()): void {
    this.acc += Math.min(Math.max(nowMs - this.lastUpdate, 0), 250);
    this.lastUpdate = nowMs;
    let steps = 0;
    while (this.acc >= FRAME_MS && steps < MAX_CATCHUP_STEPS) {
      this.stepFrame(nowMs);
      this.acc -= FRAME_MS;
      steps++;
    }
    if (this.acc >= FRAME_MS) this.acc = 0; // drop the backlog instead of spiralling
    this.monitor.tick(nowMs);
    this.render(nowMs);
  }

  /** One fixed sim step: local input, rollback advance, zone classification, checksum report. */
  stepFrame(nowMs: number = this.o.now()): void {
    const rb = this.rollback;
    if (!rb || this.status !== 'playing') return;
    const f = rb.frame;
    const idx = this.indexOf(this.playerId, rb.current);
    const input = this.o.input.poll();
    if (idx >= 0) {
      rb.addInput(idx, f, input);
      this.send({ t: 'Input', frame: f >>> 0, playerId: this.playerId, buttons: input.buttons, moveX: input.moveX, moveY: input.moveY });
    }
    const s = rb.advance();
    this.reporter.onFrame(s.frame, () => checksum(s));
    this.classify(s);
    this.hud?.setRtt(this.monitor.rttMs);
    if (this.hud) {
      const cam = this.renderer.camera({ state: s, localId: this.playerId });
      this.hud.update(s, nowMs, (c) => isVisible(cam, fromFx(c.pos.x), fromFx(c.pos.y), 0));
    }
  }

  private classify(s: SimState): void {
    const me = s.characters.find((c) => c.id === this.playerId);
    if (!me) return;
    const remotes = s.characters.filter((c) => c.id !== this.playerId).map((c) => ({ id: c.id, pos: c.pos }));
    const zones = this.zones.update(me.pos, remotes);
    for (const [id, z] of zones) {
      if (this.lastZone.get(id) === 'far' && z === 'near') this.interpolator.promote(id);
      this.lastZone.set(id, z);
    }
    for (const id of [...this.lastZone.keys()]) if (!zones.has(id)) this.lastZone.delete(id);
  }

  /** Display positions: interpolated for Far characters, blended after Far to Near promotion. */
  private computeOverrides(s: SimState, frame: number): ReadonlyMap<number, PosOverride> {
    const out = this.overrides;
    out.clear();
    for (const c of s.characters) {
      if (c.id === this.playerId) continue;
      const zone = this.zones.zoneOf(c.id) ?? 'far';
      if (zone === 'far') {
        const p = this.interpolator.sample(c.id, frame - INTERP_DELAY_FRAMES);
        if (p) out.set(c.id, p);
      } else {
        const p = this.interpolator.blend(c.id, c.pos.x, c.pos.y);
        if (this.interpolator.isBlending(c.id)) out.set(c.id, p);
      }
    }
    return out;
  }

  render(nowMs: number = this.o.now()): void {
    const { ctx } = this.o;
    const rb = this.rollback;
    if (!rb) {
      ctx.clearRect(0, 0, this.rw, this.rh);
      this.drawText(this.statusText());
      return;
    }
    const s = rb.current;
    this.renderer.render({ state: s, localId: this.playerId, stage: this.stage, overrides: this.computeOverrides(s, rb.frame) });
    if (this.hud) {
      this.hud.update(s, nowMs, () => true);
      drawHud(ctx, this.hud.getView(), this.rw, this.rh);
    }
    if (this.monitor.connectionState !== 'connected') this.drawText('Connection lost. Reconnecting...');
  }

  private statusText(): string {
    switch (this.status) {
      case 'connecting':
        return 'Connecting...';
      case 'joining':
        return 'Joining match...';
      case 'full':
        return 'Match full';
      case 'rejected':
        return 'Join rejected';
      default:
        return 'Waiting for match state...';
    }
  }

  private drawText(text: string): void {
    const { ctx } = this.o;
    ctx.fillStyle = '#fff';
    ctx.font = '20px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(text, this.rw / 2, this.rh / 2);
  }
}

function bootstrap(): void {
  const container = document.getElementById('app') ?? document.body;
  if (!checkCompat(container)) return;
  const canvas = document.getElementById('game') as HTMLCanvasElement | null;
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return;

  const params = new URLSearchParams(location.search);
  const url = params.get('server') ?? DEFAULT_SERVER_URL;
  const name = (params.get('name') ?? `Player${Math.floor(Math.random() * 1000)}`).slice(0, 16);

  const notice = document.getElementById('notice');
  const input = new InputManager({
    notify: (m) => {
      if (notice) notice.textContent = m;
    },
  });

  const fit = (): void => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  };
  fit();

  const startTraining = (): void => {
    const training = new TrainingGame({ ctx, width: canvas.width, height: canvas.height, input, now: () => performance.now() });
    window.addEventListener('resize', () => {
      fit();
      training.resize(canvas.width, canvas.height);
    });
    window.addEventListener('keydown', (e) => {
      if (!e.repeat) training.onKey(e.code);
    });
    const loop = (t: number): void => {
      training.update(t);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  };

  const startOnline = (character: number = DEFAULT_CHARACTER_ID): void => {
    const game = new GameClient({
      url,
      name,
      character,
      ctx,
      width: canvas.width,
      height: canvas.height,
      createSocket: (u) => new WebSocket(u) as unknown as SocketLike,
      input,
      now: () => performance.now(),
    });
    window.addEventListener('resize', () => {
      fit();
      game.resize(canvas.width, canvas.height);
    });
    game.connect();
    const loop = (t: number): void => {
      game.update(t);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  };

  // ?mode=play or ?mode=training skips the menu.
  const mode = params.get('mode');
  const menu = document.getElementById('menu');
  const playBtn = document.getElementById('menu-play');
  const trainingBtn = document.getElementById('menu-training');
  if (mode === 'training') return startTraining();
  if (mode === 'play' || !menu || !playBtn || !trainingBtn) return startOnline();

  menu.hidden = false;
  const launch = (start: () => void): void => {
    menu.hidden = true;
    start();
  };
  const select = document.getElementById('select');
  const chars = document.getElementById('chars');
  const confirmBtn = document.getElementById('select-confirm');
  const showSelect = (): void => {
    if (!select || !chars || !confirmBtn) return launch(startOnline);
    menu.hidden = true;
    select.hidden = false;
    let chosen = DEFAULT_CHARACTER_ID;
    const cards: HTMLElement[] = [];
    for (const t of CHARACTER_TYPES) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'char-card';
      card.setAttribute('role', 'radio');
      const preview = document.createElement('canvas');
      preview.width = 100;
      preview.height = 80;
      const g = preview.getContext('2d');
      if (g) {
        const shape = shapeForCharacter(t.id, DEFAULT_SIM_CONFIG);
        const rx = fromFx(shape.kind === 'circle' ? shape.r : shape.rx);
        const ry = fromFx(shape.kind === 'circle' ? shape.r : shape.ry);
        g.fillStyle = '#4af';
        g.beginPath();
        g.ellipse(50, 40, rx, ry, 0, 0, Math.PI * 2);
        g.fill();
      }
      const label = document.createElement('span');
      label.textContent = t.name;
      card.append(preview, label);
      card.addEventListener('click', () => {
        chosen = t.id;
        refresh();
      });
      cards.push(card);
      chars.append(card);
    }
    const refresh = (): void => {
      CHARACTER_TYPES.forEach((t, i) => cards[i]!.setAttribute('aria-checked', String(t.id === chosen)));
    };
    refresh();
    confirmBtn.addEventListener(
      'click',
      () => {
        select.hidden = true;
        startOnline(chosen);
      },
      { once: true },
    );
    cards[CHARACTER_TYPES.findIndex((t) => t.id === chosen)]?.focus();
  };
  playBtn.addEventListener('click', showSelect, { once: true });
  trainingBtn.addEventListener('click', () => launch(startTraining), { once: true });
  playBtn.focus();
}
if (typeof document !== 'undefined' && typeof window !== 'undefined') bootstrap();
