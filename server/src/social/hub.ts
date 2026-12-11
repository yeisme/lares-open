import type { ControlPlane } from '../core.js';
import { SocialService } from './service.js';
import { CanvasService } from './canvas.js';
import { MissionBook } from './missions.js';
import { Rhythm } from './rhythm.js';
import { TasteBook } from './taste.js';
import { WatcherBook } from './event-watchers.js';
import { VerifierBook } from './verifier.js';
import { BrowserCopilotBook } from './browser-copilot.js';
import { FederationBook } from './federation.js';
import { createLiveResponder } from './live-responder.js';

export class SocialHub {
  readonly svc = new SocialService();
  readonly taste = new TasteBook(this.svc);
  readonly canvas = new CanvasService(this.svc, this.taste);
  readonly missions = new MissionBook(this.svc);
  readonly rhythm = new Rhythm(this.svc);
  readonly verifier = new VerifierBook(this.svc);
  readonly watchers = new WatcherBook(this.svc);
  readonly copilot = new BrowserCopilotBook(this.svc);
  readonly federation = new FederationBook(this.svc);
  constructor(control?: ControlPlane) {
    if (!control) return;
    this.svc.isLocked = (owner) => control.store.deviceLocked.get(owner) ?? false;
    this.svc.onChanged = (owner, ev) => {
      const data: Record<string, unknown> = { topic: ev.topic, ...(ev.space_ref ? { space_ref: ev.space_ref } : {}), ...(ev.group_ref ? { group_ref: ev.group_ref } : {}), ...(ev.ref ? { ref: ev.ref } : {}) };
      control.store.emit('social.changed', ev.space_ref ?? ev.group_ref ?? ev.ref ?? owner, { owner_ref: owner }, data);
    };
    if (process.env.PA_SOCIAL_LIVE_LLM === '1') {
      this.svc.responder = createLiveResponder(undefined, (bot) => {
        if (!bot.space_ref || this.svc.isLocked(bot.owner_ref)) return '';
        const tastes = (this.taste.list(bot.owner_ref, 'active').rules as Array<{ text?: string }>).map((r) => r.text ?? '').filter(Boolean);
        return this.svc.contextPack(bot.owner_ref, bot.space_ref, tastes, 2048).serialized_prompt;
      });
    }
  }
}
