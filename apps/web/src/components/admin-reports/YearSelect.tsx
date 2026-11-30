import { currentYear } from "../../lib/format.ts";
import { ChevronIcon } from "../ui/icons.tsx";
import { Button, Select } from "../ui/index.tsx";
import "./admin-reports.css";

/** 연도 고르기: [2026년] [∧] [∨] (달력의 이전·다음 달 버튼과 같은 모양) */
export function YearSelect({ value, onChange }: { value: number; onChange: (year: number) => void }) {
  const now = currentYear();
  const first = Math.min(now - 5, value);
  const last = Math.max(now + 3, value);
  const years: number[] = [];
  for (let y = last; y >= first; y--) years.push(y);
  return (
    <div className="year-select" role="group" aria-label="연도">
      <Select value={value} aria-label="연도 선택" onChange={(e) => onChange(Number(e.target.value))}>
        {years.map((y) => (
          <option key={y} value={y}>
            {y}년
          </option>
        ))}
      </Select>
      <div className="year-select-nav">
        {(
          [
            [-1, "up", "이전 연도"],
            [1, "down", "다음 연도"],
          ] as const
        ).map(([dir, icon, label]) => (
          <Button key={dir} variant="ghost" icon title={label} aria-label={label} onClick={() => onChange(value + dir)}>
            <ChevronIcon dir={icon} />
          </Button>
        ))}
      </div>
    </div>
  );
}
