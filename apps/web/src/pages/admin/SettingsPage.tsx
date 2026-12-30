import { ApprovalRolesCard } from "../../components/masters/ApprovalRolesCard.tsx";
import { BackupScheduleCard } from "../../components/masters/BackupScheduleCard.tsx";
import { CategoriesCard } from "../../components/masters/CategoriesCard.tsx";
import { DepartmentsCard } from "../../components/masters/DepartmentsCard.tsx";
import { FooterImageCard } from "../../components/masters/FooterImageCard.tsx";
import { GrantModeCard } from "../../components/masters/GrantModeCard.tsx";
import { NasBackupCard } from "../../components/masters/NasBackupCard.tsx";
import { WorkHoursDefaultsCard } from "../../components/masters/WorkHoursDefaultsCard.tsx";
import { ErrorText, PageHeader, Spinner } from "../../components/ui/index.tsx";
import { useSettings } from "../../lib/queries.ts";
import "./masters.css";

export function SettingsPage() {
  const settings = useSettings();

  return (
    <div>
      <PageHeader title="설정" description="근무시간 기본값, 소속·구분 목록, 결재칸, 부여 방식, 푸터 이미지, 자동 백업 방식, NAS 백업 폴더를 정합니다." />

      {settings.isPending ? (
        <Spinner />
      ) : settings.error ? (
        <ErrorText error={settings.error} />
      ) : (
        <div className="stack settings-card">
          <WorkHoursDefaultsCard settings={settings.data} />
          <DepartmentsCard />
          <CategoriesCard />
          <ApprovalRolesCard />
          <GrantModeCard />
          <FooterImageCard />
          <BackupScheduleCard />
          <NasBackupCard />
        </div>
      )}
    </div>
  );
}
