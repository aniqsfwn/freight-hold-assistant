import type { DatabaseSync } from 'node:sqlite'

export interface AuditEntry {
  actorId: number | null
  action: string
  entity: string
  entityId: string | null
  oldValue?: unknown
  newValue?: unknown
  reason?: string | null
  requestId?: string | null
}

const asText = (value: unknown) => value === undefined || value === null ? null : JSON.stringify(value)

/** Appends one audit record. Triggers in the database refuse any later change or deletion. */
export function audit(db: DatabaseSync, entry: AuditEntry): void {
  db.prepare(`INSERT INTO audit_log (actor_id, action, entity, entity_id, old_value, new_value, reason, request_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(entry.actorId, entry.action, entry.entity, entry.entityId, asText(entry.oldValue), asText(entry.newValue),
      entry.reason ?? null, entry.requestId ?? null)
}
