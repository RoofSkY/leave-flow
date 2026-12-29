import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FOOTER_ALIGN_LABEL,
  FOOTER_HEIGHT_MAX_MM,
  FOOTER_HEIGHT_MIN_MM,
  footerImageInput,
  type FooterAlign,
  type FooterImage,
} from "@leave-flow/shared";
import { Button, ErrorText, Spinner, useToast } from "../ui/index.tsx";
import { api, errorMessage } from "../../lib/api.ts";
import { DEFAULT_FOOTER_IMAGE, readFooterImage } from "../../lib/footerImage.ts";
import { invalidateLeaveData, qk } from "../../lib/queries.ts";
import { AmountBox, FieldGroup } from "./inputs.tsx";

/** 양식 너비(mm) = A4 210 − 좌우 여백 15씩 (print.css 의 .print-sheet). 미리보기를 이 너비에 비례해 그림 */
const FORM_WIDTH_MM = 180;

type FooterForm = Omit<FooterImage, "heightMm"> & { heightMm: number | "" };

/** 설정: 출력 양식(휴가원·시간외근무 신청서) 맨 아래에 넣을 이미지 */
export function FooterImageCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const query = useQuery({
    queryKey: qk.footerImage(),
    queryFn: () => api.get<FooterImage>("/api/settings/footer-image"),
  });
  /** 바꾼 값만 */
  const [draft, setDraft] = useState<Partial<FooterForm>>({});
  const set = (patch: Partial<FooterForm>) => setDraft((d) => ({ ...d, ...patch }));
  const fileInput = useRef<HTMLInputElement>(null);
  const saved = query.data;
  const form: FooterForm | undefined = saved && { ...saved, ...draft };
  const dirty =
    !!saved && !!form && (form.image !== saved.image || form.heightMm !== saved.heightMm || form.align !== saved.align);
  const heightCheck = footerImageInput.shape.heightMm.safeParse(form?.heightMm);
  const heightError = heightCheck.success ? null : heightCheck.error.issues[0]?.message;

  const onPick = async (file: File) => {
    try {
      set({ image: await readFooterImage(file) });
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const save = useMutation({
    mutationFn: () => api.put<FooterImage>("/api/settings/footer-image", form),
    onSuccess: (r) => {
      qc.setQueryData(qk.footerImage(), r);
      setDraft({});
      // 열어 둔 출력 데이터에도 이미지가 들어 있음
      void invalidateLeaveData(qc);
      toast("푸터 이미지를 저장했습니다.");
    },
    onError: (err) => toast(errorMessage(err), "error"),
  });

  return (
    <section className="card">
      <h2 className="section-title">푸터 이미지</h2>
      <p className="settings-item-desc">
        휴가원·시간외근무 신청서를 출력할 때 양식 맨 아래에 들어가는 이미지입니다. PNG·JPG 파일을 1MB까지 쓸 수 있습니다.
        미리보기의 너비가 출력 양식의 너비입니다.
      </p>
      {query.isPending ? (
        <Spinner />
      ) : query.error ? (
        <ErrorText error={query.error} />
      ) : form ? (
        <>
          <div className="footer-image-preview" style={{ justifyContent: form.align }}>
            <img
              src={form.image ?? DEFAULT_FOOTER_IMAGE}
              alt="푸터 이미지 미리보기"
              style={{
                height: `calc(${form.heightMm || query.data.heightMm} / ${FORM_WIDTH_MM} * 100cqw)`,
                objectPosition: form.align,
              }}
            />
          </div>
          <div className="footer-image-pick">
            <Button size="sm" disabled={save.isPending} onClick={() => fileInput.current?.click()}>
              이미지 고르기…
            </Button>
            <Button size="sm" disabled={form.image === null || save.isPending} onClick={() => set({ image: null })}>
              기본 이미지로
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void onPick(file);
              }}
            />
          </div>
          <div className="footer-image-layout">
            <FieldGroup
              label="높이"
              error={heightError}
              hint={`${FOOTER_HEIGHT_MIN_MM}~${FOOTER_HEIGHT_MAX_MM}mm (기본 11mm). 가로는 비율대로, 양식 너비까지만 커집니다. 크게 하면 그만큼 양식의 내용 칸이 줄어듭니다.`}
            >
              <div className="amount-input">
                <AmountBox
                  value={form.heightMm}
                  max={FOOTER_HEIGHT_MAX_MM}
                  unit="mm"
                  label="푸터 이미지 높이 (mm)"
                  invalid={!!heightError}
                  onChange={(heightMm) => set({ heightMm })}
                />
              </div>
            </FieldGroup>
            <FieldGroup label="위치">
              <div className="chip-group">
                {(Object.keys(FOOTER_ALIGN_LABEL) as FooterAlign[]).map((a) => (
                  <button key={a} type="button" className="chip" aria-pressed={form.align === a} onClick={() => set({ align: a })}>
                    {FOOTER_ALIGN_LABEL[a]}
                  </button>
                ))}
              </div>
            </FieldGroup>
          </div>
          <div className="settings-actions">
            <Button disabled={!dirty || save.isPending} onClick={() => setDraft({})}>
              되돌리기
            </Button>
            <Button variant="primary" disabled={!dirty || !!heightError || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? "저장 중…" : "저장"}
            </Button>
          </div>
        </>
      ) : null}
    </section>
  );
}
