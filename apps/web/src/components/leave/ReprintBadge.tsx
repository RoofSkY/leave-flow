import { needsReprint, type LeaveRequest } from "@leave-flow/shared";
import { Badge } from "../ui/index.tsx";

/**
 * 출력한 종이와 지금 내용이 다를 때의 표시. 까닭에 따라 문구를 나눔:
 * 출력 뒤 이 휴가원을 고침(수정·복구) / 출력 뒤 양식의 숫자가 바뀜(다른 휴가원·부여·공휴일·계산 규칙 등)
 * @param detail 상세 창용 긴 문구 ("출력 후 …")
 */
export function ReprintBadge({ request, detail = false }: { request: LeaveRequest; detail?: boolean }) {
  const prefix = detail ? "출력 후 " : "";
  if (needsReprint(request)) {
    return (
      <Badge tone="warning" title="출력한 뒤에 이 휴가원을 수정·복구해서 출력한 종이와 내용이 다를 수 있습니다. 다시 출력해 결재를 받으세요.">
        {prefix}수정됨 · 다시 출력 필요
      </Badge>
    );
  }
  if (request.printChanged) {
    return (
      <Badge
        tone="warning"
        title="출력한 뒤에 다른 휴가원·부여·공휴일 등이 바뀌어 양식의 사용 시간이나 휴가현황 숫자가 달라졌습니다. 다시 출력해 결재를 받으세요."
      >
        {prefix}휴가현황 바뀜 · 다시 출력 필요
      </Badge>
    );
  }
  return null;
}
