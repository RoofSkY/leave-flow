import { FOOTER_IMAGE_MAX_BYTES } from "@leave-flow/shared";

/** 푸터 이미지를 지정하지 않았을 때 (원본 양식의 로고) */
export const DEFAULT_FOOTER_IMAGE = "/logo.jpg";

/** 고른 이미지 파일을 data: URL 로. 쓸 수 없는 파일이면 화면에 보여 줄 메시지로 실패 */
export async function readFooterImage(file: File): Promise<string> {
  if (file.type !== "image/png" && file.type !== "image/jpeg") {
    throw new Error("푸터 이미지는 PNG·JPG 파일만 쓸 수 있습니다.");
  }
  if (file.size > FOOTER_IMAGE_MAX_BYTES) throw new Error("푸터 이미지는 1MB 이하만 쓸 수 있습니다.");
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("이미지 파일을 읽지 못했습니다."));
    reader.readAsDataURL(file);
  });
  // 깨진 파일이면 출력할 때 빈칸이 되므로 실제로 열리는지 확인
  const img = new Image();
  img.src = url;
  await img.decode().catch(() => {
    throw new Error("이미지 파일을 열 수 없습니다. 다른 파일을 고르세요.");
  });
  return url;
}
