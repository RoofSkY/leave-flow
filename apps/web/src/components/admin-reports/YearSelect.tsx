import { useEffect, useState } from "react";
import { ChevronIcon } from "../ui/icons.tsx";
import { Button, TextInput } from "../ui/index.tsx";
import "./admin-reports.css";

const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

/**
 * 연도 고르기: [2026] 년 [∧] [∨] (달력의 이전·다음 달 버튼과 같은 모양).
 * 연도는 직접 입력 → 네 자리(2000~2100)가 되면 바로 반영, 잘못 둔 채 칸을 벗어나면 원래 값으로
 */
export function YearSelect({
  value,
  onChange,
  disabled,
}: {
  value: number;
  onChange: (year: number) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const valid = (y: number) => Number.isInteger(y) && y >= MIN_YEAR && y <= MAX_YEAR;

  const type = (text: string) => {
    const digits = text.replace(/\D/g, "").slice(0, 4);
    setDraft(digits);
    const y = Number(digits);
    if (digits.length === 4 && valid(y) && y !== value) onChange(y);
  };

  return (
    <div className="year-select" role="group" aria-label="연도">
      <TextInput
        value={draft}
        inputMode="numeric"
        maxLength={4}
        aria-label="연도 입력"
        disabled={disabled}
        onChange={(e) => type(e.target.value)}
        onBlur={() => setDraft(String(value))}
        onFocus={(e) => e.target.select()}
      />
      <span className="year-select-unit">년</span>
      <div className="year-select-nav">
        {(
          [
            [-1, "up", "이전 연도"],
            [1, "down", "다음 연도"],
          ] as const
        ).map(([dir, icon, label]) => (
          <Button
            key={dir}
            variant="ghost"
            icon
            title={label}
            aria-label={label}
            disabled={disabled || !valid(value + dir)}
            onClick={() => onChange(value + dir)}
          >
            <ChevronIcon dir={icon} />
          </Button>
        ))}
      </div>
    </div>
  );
}
