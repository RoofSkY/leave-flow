import { execute, type Db } from "../db/index.ts";

const TABLES = {
  leave: { docs: "leave_requests", clears: "leave_notice_clears" },
  overtime: { docs: "overtime_requests", clears: "overtime_notice_clears" },
} as const;

/** 문서의 최근 출력일시 갱신 (출력 이력은 부르는 쪽이 변경 이력 print 로 남김). 계정마다 삭제한 알림 기록은 쓸모가 없어짐 */
export function recordPrint(db: Db, docType: "leave" | "overtime", docId: number, at: string): void {
  const { docs, clears } = TABLES[docType];
  execute(db, `UPDATE ${docs} SET last_printed_at = ? WHERE id = ?`, [at, docId]);
  execute(db, `DELETE FROM ${clears} WHERE request_id = ?`, [docId]);
}

/**
 * 출력 안 함·출력한 뒤 바뀜 알림 삭제: 삭제한 계정에서만 사라지고 다른 사람의 알림은 그대로.
 * 문서는 건드리지 않고 삭제한 일시만 남김 (그 뒤에 또 고치면 다시 알림)
 */
export function recordNoticeCleared(
  db: Db,
  docType: "leave" | "overtime",
  docId: number,
  at: string,
  memberId: number,
): void {
  const { clears } = TABLES[docType];
  execute(db, `INSERT OR REPLACE INTO ${clears} (member_id, request_id, cleared_at) VALUES (?, ?, ?)`, [memberId, docId, at]);
}
