import type { AuditEntity } from "@leave-flow/shared";
import { execute, queryAll, type Db } from "../db/index.ts";
import { conflict } from "../lib/errors.ts";
import { writeAudit } from "./audit.ts";

/** 순서를 바꿀 수 있는 목록: 목록 API와 같은 행·정렬 (휴가 종류는 영구 삭제된 종류 빼고 비활성 포함) */
const LISTS = {
  leave_types: { where: "WHERE deleted = 0", orderBy: "sort_order, id", entity: "leave_type", label: "휴가 종류" },
  departments: { where: "", orderBy: "sort_order, name", entity: "department", label: "소속" },
  categories: { where: "", orderBy: "sort_order, name", entity: "category", label: "구분" },
  approval_roles: { where: "", orderBy: "sort_order, name", entity: "approval_role", label: "결재칸" },
} as const satisfies Record<string, { where: string; orderBy: string; entity: AuditEntity; label: string }>;

/**
 * 순서 바꾸기: 목록 전부의 id를 새 순서대로 받아 sort_order 를 1부터 다시 매김. 순서가 바뀌었으면 변경 이력 한 건.
 * 빠지거나 겹친 id가 있으면(그 사이 목록이 바뀜) 409. transaction 안에서 부를 것.
 */
export function saveSortOrder(db: Db, table: keyof typeof LISTS, ids: readonly number[], ip: string, now: string): void {
  const { where, orderBy, entity, label } = LISTS[table];
  const before = queryAll<{ id: number; name: string }>(db, `SELECT id, name FROM ${table} ${where} ORDER BY ${orderBy}`);
  const known = new Set(before.map((r) => r.id));
  if (ids.length !== before.length || new Set(ids).size !== ids.length || !ids.every((id) => known.has(id))) {
    throw conflict(`${label} 목록이 바뀌었습니다. 화면을 새로 고친 뒤 다시 하세요.`);
  }
  ids.forEach((id, i) => {
    execute(db, `UPDATE ${table} SET sort_order = ?, updated_at = ? WHERE id = ? AND sort_order <> ?`, [
      i + 1,
      now,
      id,
      i + 1,
    ]);
  });
  if (ids.some((id, i) => id !== before[i]?.id)) {
    const nameOf = new Map(before.map((r) => [r.id, r.name]));
    writeAudit(
      db,
      ip,
      {
        entity,
        action: "update",
        summary: `${label} 순서 변경`,
        before: before.map((r) => r.name),
        after: ids.map((id) => nameOf.get(id)),
      },
      now,
    );
  }
}
