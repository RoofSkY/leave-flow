import { useState, type DragEvent } from "react";
import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useToast } from "../ui/index.tsx";
import { api, errorMessage } from "../../lib/api.ts";

/** 행의 아래쪽 절반이면 그 행 뒤에 넣음 */
const isAfter = (e: DragEvent<HTMLElement>) => {
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientY > r.top + r.height / 2;
};

/**
 * 끌어서 순서 바꾸기 (휴가 종류·소속·구분·결재칸).
 * 손잡이를 끌어 다른 행의 위·아래 절반에 놓으면 그 자리에 넣고, 목록 전부(화면에 숨긴 행 포함)의 새 순서를 저장.
 * 놓자마자 queryKey 의 목록을 새 순서로 바꿔 두고, 저장 뒤에는(실패해도) refresh 로 다시 불러옴.
 */
export function useDragReorder<T extends { id: number; sortOrder: number }>({
  items,
  url,
  queryKey,
  refresh,
}: {
  /** 목록 전부 (화면에 숨긴 행 포함) */
  items: readonly T[];
  /** 저장: PUT { ids } */
  url: string;
  queryKey: QueryKey;
  refresh: () => Promise<unknown>;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<{ id: number; after: boolean } | null>(null);

  const save = useMutation({
    mutationFn: (next: T[]) => api.put<T[]>(url, { ids: next.map((t) => t.id) }),
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey });
      qc.setQueryData(queryKey, next.map((t, i) => ({ ...t, sortOrder: i + 1 })));
    },
    onError: (err) => toast(errorMessage(err), "error"),
    onSettled: () => refresh(),
  });

  const drop = (targetId: number, after: boolean) => {
    const moved = items.find((t) => t.id === dragId);
    if (!moved || moved.id === targetId) return;
    const next = items.filter((t) => t !== moved);
    next.splice(next.findIndex((t) => t.id === targetId) + (after ? 1 : 0), 0, moved);
    if (next.some((t, i) => t !== items[i])) save.mutate(next);
  };

  return {
    /** 목록(tbody·ul): 목록 밖으로 나가면 놓을 자리 표시를 지움 */
    listProps: {
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null);
      },
    },
    /** 행(tr·li)에 놓기 */
    rowProps: (id: number) => ({
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (dragId === null) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        const after = isAfter(e);
        if (dropAt?.id !== id || dropAt.after !== after) setDropAt({ id, after });
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        if (dragId === null) return;
        e.preventDefault();
        drop(id, isAfter(e));
      },
    }),
    /** 행 class: 끄는 행 dragging, 놓을 자리 drop-before·drop-after */
    rowClass: (id: number) =>
      id === dragId ? "dragging" : dropAt?.id === id ? (dropAt.after ? "drop-after" : "drop-before") : undefined,
    /** 손잡이: 끌면 행(tr·li) 전체가 따라옴 */
    handleProps: (id: number) => ({
      className: "drag-handle",
      draggable: !save.isPending,
      title: "끌어서 순서 바꾸기",
      onDragStart: (e: DragEvent<HTMLElement>) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(id));
        const row = e.currentTarget.closest<HTMLElement>("tr, li");
        if (row) e.dataTransfer.setDragImage(row, 12, row.offsetHeight / 2);
        setDragId(id);
      },
      onDragEnd: () => {
        setDragId(null);
        setDropAt(null);
      },
    }),
  };
}
