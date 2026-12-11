import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { PairingService, decryptE2eePayload, deriveSharedAesKey, encryptE2eePayload, generateX25519KeyPair } from '../src/realtime/pairing.js';
test('X25519 AES-GCM roundtrip and replay rejection', async () => { const a = await generateX25519KeyPair(); const b = await generateX25519KeyPair(); const ka = await deriveSharedAesKey(a.privateKey, b.publicKey); const kb = await deriveSharedAesKey(b.privateKey, a.publicKey); const envelope = await encryptE2eePayload(ka, { text: 'ok' }, 1); expect(await decryptE2eePayload(kb, envelope)).toEqual({ text: 'ok' }); const service = new PairingService(); const ticket = service.createPairingTicket('owner'); const companion = await service.claimPairingTicket('owner', ticket.ticket_id, ticket.pairing_code!, 'AQ'); service.acceptEnvelope('owner', companion.companion_id, envelope); expect(() => service.acceptEnvelope('owner', companion.companion_id, envelope)).toThrow('request_replay_rejected'); });

test('paired companions survive a Hub restart and keep replay protection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lares-pairing-'));
  try {
    const firstDb = await createPgliteAssistantDb(join(dir, 'pg'));
    await migrateAssistantDb(firstDb.db);
    const first = new PairingService(() => 1_000);
    await first.attach(firstDb.db);
    const ticket = first.createPairingTicket('owner');
    const companion = await first.claimPairingTicket('owner', ticket.ticket_id, ticket.pairing_code!, 'AQ', 'Phone');
    first.acceptEnvelope('owner', companion.companion_id, { seq: 4, iv: 'AA', ciphertext: 'AA' });
    await first.settle();
    await firstDb.close();

    const secondDb = await createPgliteAssistantDb(join(dir, 'pg'));
    const second = new PairingService(() => 2_000);
    await second.attach(secondDb.db);
    expect(second.listCompanions('owner')[0]).toMatchObject({ companion_id: companion.companion_id, label: 'Phone', last_seq: 4 });
    expect(() => second.acceptEnvelope('owner', companion.companion_id, { seq: 4, iv: 'AA', ciphertext: 'AA' })).toThrow('request_replay_rejected');
    second.acceptEnvelope('owner', companion.companion_id, { seq: 5, iv: 'AA', ciphertext: 'AA' });
    await second.settle();
    await secondDb.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
