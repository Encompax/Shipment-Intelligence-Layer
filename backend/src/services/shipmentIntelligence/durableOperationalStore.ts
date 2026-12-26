import { intakeCollection } from '../intake/intakeStore';
import { SilWorkflowEvent } from './types';

import type { Transaction } from 'firebase-admin/firestore';

// Operational records kept in Firestore under silWorkspaces/<org>/<kind>, so
// they survive Cloud Run restarts and are the same on every instance.
export type RecordKind = 'loads' | 'carriers' | 'lanes' | 'marketRates' | 'shipments' | 'postings' | 'bids' | 'leanRecords';
const recordId = (id: string) => {
  if (!id || Buffer.byteLength(id) > 1000) throw new Error('Invalid operational record ID.');
  return Buffer.from(id).toString('base64url');
};
const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export async function listDurableRecords<T>(kind: RecordKind, workspaceId?: string): Promise<T[]> {
  const snapshot = await intakeCollection(workspaceId!, kind).orderBy('updatedAt', 'desc').get();
  return snapshot.docs.map((doc) => doc.data()).filter((value) => value.workspaceId === workspaceId) as T[];
}

export async function getDurableRecord<T>(kind: RecordKind, id: string, workspaceId?: string): Promise<T | null> {
  const snapshot = await intakeCollection(workspaceId!, kind).doc(recordId(id)).get();
  const record = snapshot.data();
  return record?.workspaceId === workspaceId ? record as T : null;
}

export async function saveDurableRecord(kind: RecordKind, id: string, value: { workspaceId?: string }, create = false, event?: SilWorkflowEvent) {
  const collection = intakeCollection(value.workspaceId!, kind);
  const ref = collection.doc(recordId(id));
  const data = { ...clean(value), updatedAt: new Date().toISOString() };
  const batch = collection.firestore.batch();
  if (create) batch.create(ref, data);
  else batch.set(ref, data);
  if (event) {
    if (event.workspaceId !== value.workspaceId) throw new Error('Workflow event ownership does not match its record.');
    batch.create(intakeCollection(value.workspaceId!, 'workflowEvents').doc(event.eventId), clean(event));
  }
  await batch.commit();
}

export async function updateDurableLoadStatus(loadId: string, workspaceId: string, status: string) {
  await intakeCollection(workspaceId, 'loads').doc(recordId(loadId)).update({ status, updatedAt: new Date().toISOString() });
}

// Reads records of one kind matching a field, e.g. the bids on one load.
export async function listDurableRecordsWhere<T>(kind: RecordKind, workspaceId: string, field: string, value: string): Promise<T[]> {
  const snapshot = await intakeCollection(workspaceId, kind).where(field, '==', value).get();
  return snapshot.docs.map((doc) => doc.data()).filter((item) => item.workspaceId === workspaceId) as T[];
}

export type DurableTransaction = {
  get<T>(kind: RecordKind, id: string): Promise<T | null>;
  where<T>(kind: RecordKind, field: string, value: string): Promise<T[]>;
  set(kind: RecordKind, id: string, value: { workspaceId?: string }): void;
};

// Runs reads and writes in one Firestore transaction, so a decision based on
// what was read (say, that no other bid is awarded) can't be undone by a
// concurrent write. Firestore retries the function if the data changed.
export async function runDurableTransaction<R>(workspaceId: string, fn: (tx: DurableTransaction) => Promise<R>): Promise<R> {
  const firestore = intakeCollection(workspaceId, 'loads').firestore;
  return firestore.runTransaction(async (transaction: Transaction) => {
    const writes: Array<() => void> = [];
    const helpers: DurableTransaction = {
      async get<T>(kind: RecordKind, id: string) {
        const snapshot = await transaction.get(intakeCollection(workspaceId, kind).doc(recordId(id)));
        const record = snapshot.data();
        return record?.workspaceId === workspaceId ? (record as T) : null;
      },
      async where<T>(kind: RecordKind, field: string, value: string) {
        const snapshot = await transaction.get(intakeCollection(workspaceId, kind).where(field, '==', value));
        return snapshot.docs.map((doc) => doc.data()).filter((item) => item.workspaceId === workspaceId) as T[];
      },
      set(kind: RecordKind, id: string, value: { workspaceId?: string }) {
        if (value.workspaceId !== workspaceId) throw new Error('Record ownership does not match its organization.');
        // Firestore needs every read before the first write, so writes wait until the end.
        writes.push(() => transaction.set(intakeCollection(workspaceId, kind).doc(recordId(id)), { ...clean(value), updatedAt: new Date().toISOString() }));
      },
    };
    const result = await fn(helpers);
    writes.forEach((write) => write());
    return result;
  });
}
