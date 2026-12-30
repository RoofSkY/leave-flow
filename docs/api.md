# API

화면(`apps/web`)과 서버(`apps/server/src/routes`)가 주고받는 API입니다. 응답 타입은 `packages/shared/src/types.ts`, 입력 검사는 `packages/shared/src/schemas.ts`가 기준입니다.

## 공통 규칙

- 모든 API는 `/api` 아래 JSON입니다. 날짜 `YYYY-MM-DD`, 일시 `YYYY-MM-DDTHH:MM`, 기록 일시 `YYYY-MM-DD HH:MM:SS` (모두 로컬 시각, 2000~2100년).
- 시간 양은 모두 **분** 단위 정수입니다. 1일 = 그 직원의 하루 근무시간 (`dayMinutesOf`, 점심 제외).
- 오류는 `{ "error": "화면에 그대로 보여 줄 한국어 메시지" }`입니다. 400 입력 오류, 401 로그인 필요, 403 권한 없음, 404 없음, 409 상태상 불가(취소된 문서 수정 등), 429 5번 틀려 1분 잠김.
- 생성은 201, 삭제는 204입니다 (공휴일 삭제는 재계산 결과와 함께 200).
- 휴가원·시간외근무 신청서 수정(PUT)은 수정 창을 열 때의 `updatedAt`을 `baseUpdatedAt`으로 보냅니다. 그 사이 다른 사람이 저장했으면 409, 없으면 400.
- **로그인**: 세션 쿠키 `lf_session`(HttpOnly). API마다 공개·로그인·관리자 중 무엇이 필요한지 `lib/access.ts`의 표에 적고, 표에 없는 API를 만들면 서버가 시작하지 않습니다. 비밀번호를 바꿔야 하는 계정은 `GET /api/auth/state`·`PUT /api/auth/account`·`POST /api/auth/logout`만 됩니다 (그 밖은 403). 일반 계정은 휴가원 작성·수정·취소·복구·제출일 수정이 본인 것만(403, 출력은 모두), 변경 이력은 휴가원·시간외근무 신청서 하나의 기록(`entity`+`entityId`)만 봅니다. 변경 이력에는 작업한 계정(`memberName`)이 남습니다.
- `app.ts`의 `checkApiRequest`가 요청을 먼저 검사합니다.
  - Host가 IP 주소·`localhost`·이 PC 이름·`allowedHosts`가 아니면 403
  - GET 외 요청의 `Origin`이 Host와 다르면 403
  - POST·PUT·PATCH 본문은 JSON만 받음 (415). 백업 파일 올리기만 `application/octet-stream`
- 서버 코드: 데이터 변경은 `transaction()` 안에서 `writeAudit()`(변경 이력)과 함께 하고, 오늘·지금은 `ctx.today()`·`ctx.now()`를 씁니다. 휴가 종류 이름에 의존하는 코드는 쓰지 않습니다 (처음 설치 시 종류는 0개).
- 화면 코드: 휴가·부여·잔여에 영향을 주는 변경 뒤에는 `invalidateLeaveData()`를 부릅니다.

## 경로

| 영역              | 경로                                                                                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 상태              | `GET /api/health` → `{ ok, version }`                                                                                                                                                                             |
| 로그인            | `GET /api/auth/state` → `AuthState`, `POST /api/auth/login` (`{ loginId, password, remember }`), `POST /api/auth/logout`, `PUT /api/auth/account` (`{ loginId?, currentPassword, newPassword }`, 본인 아이디·비밀번호. `loginId` 없음·`newPassword` `""` = 그대로, 지금 비밀번호 5번 틀리면 429), `GET /api/auth/filters` → `SavedFilters` (본인이 기억한 화면별 필터), `PUT /api/auth/filters/:screen` (그 화면의 필터 JSON 객체·배열, 204. 화면 이름은 `FILTER_SCREENS`) |
| 회원 (관리자)     | `GET /api/members` → `Member[]`, `POST /api/members` (`{ employeeId, loginId, password }`, 임시 비밀번호), `PUT …/:id/login-id` (`{ loginId }`), `POST …/:id/reset-password` (`{ password }`), `POST …/:id/delete`, `PUT …/:id/admin` (`{ isAdmin }`, admin 계정만) |
| 직원              | `GET /api/employees?includeInactive&includeDeleted`, `POST /api/employees`, `PUT /api/employees/:id`, `POST …/:id/deactivate`·`/activate`, `GET …/:id/delete-check`, `POST …/:id/delete` (`{ confirmName }`)    |
| 휴가 종류         | `GET /api/leave-types?includeInactive`, `POST`, `PUT …/:id`, `POST …/:id/rule-preview` → `LeaveTypeRuleChange[]`, `PUT …/order` (`{ ids }`), `POST …/:id/deactivate`·`/activate`, `GET …/:id/delete-check`, `POST …/:id/delete`                                     |
| 부여 내역         | `GET /api/grants?from&to`, `POST /api/grants/bulk` (직원 여러 명 × 종류 여러 개), `PUT …/:id`, `DELETE …/:id`                                                                                          |
| 부여 규칙 (관리자) | `GET /api/grant-rules` → `GrantRuleStatus` (부여 방식, 오늘부터 31일 뒤까지 할 부여, 확인할 자동 부여), `POST …/grant` (`{ items: { employeeId, leaveTypeId, key, dueOn, days, hours, minutes }[] }`), `POST …/skip` (`{ items: { employeeId, leaveTypeId, key, dueOn }[] }`), `POST …/seen` (`{ grantIds }`), `PUT …/mode` (`{ auto }`). 바꾸는 요청도 모두 바뀐 `GrantRuleStatus`를 돌려주고, 그사이 목록이 바뀌었으면 409. 규칙은 휴가 종류의 `grantRules`·`grantRulesFrom`, 근속 기준은 직원의 `hiredOn` |
| 기존 잔여량       | `GET /api/opening-balances?year&employeeId&from&to`, `PUT /api/opening-balances` (직원·종류·연도로 저장), `DELETE …/:id`                                                                                                  |
| 잔여              | `GET /api/balances?employeeId&year&date&requestId` → `BalanceRow[]` (`date` = 그 날짜에 내는 휴가원 기준: 그날까지 받은 부여·낸 휴가원. `requestId` = 수정 중인 휴가원, 빼고 그 순서까지), `GET /api/balances/ledger?employeeId&year` → `EmployeeLedger` (직원별 기록: 날짜순, 종류별 누계)                                                                                                                                                              |
| 휴가원            | `GET /api/leave-requests?employeeId&department&category&leaveTypeId&status&from&to&limit&offset`, `GET …/:id`, `POST …/preview`, `POST /api/leave-requests`, `PUT …/:id`, `PUT …/:id/applied-on` (`{ appliedOn, baseUpdatedAt }`, 제출일만), `POST …/:id/cancel`·`/restore`·`/delete`, `GET …/:id/print-data`, `POST …/:id/print`, `POST …/:id/clear-notice` (`{ baseUpdatedAt }`, 출력 안 함·출력 후 바뀜 알림 삭제. 부른 계정에서만 사라져 `noticeClearedAt`·`printChanged`가 보는 계정마다 다를 수 있음), `POST …/clear-unprinted` (`{ docs: { id, baseUpdatedAt }[] }`, 출력 안 함 알림 한 번에 삭제 → `{ cleared }`. 그사이 바뀐 문서는 건너뜀) |
| 알림              | `GET /api/notices` → `MyNotices` (본인이 확인할 일. 관리자는 마지막 백업 오류 `backupError`, 부여일이 된 규칙 부여 수 `dueGrants`, 확인할 자동 부여 수 `unseenGrants`도, 직원과 연결되지 않은 계정은 목록이 빔), `GET /api/notices/all` → `Notices` (모든 활성 직원, 관리자만) |
| 달력·부재자       | `GET /api/calendar/events?from&to&includeCancelled`, `GET /api/absences?date`                                                                                                                                     |
| 시간외근무 신청서 | `GET /api/overtime?kind&status&from&to`, `POST /api/overtime`, `PUT …/:id`, `PUT …/:id/submitted-on` (`{ submittedOn, baseUpdatedAt }`, 일반의 제출일만), `POST …/:id/cancel`·`/restore`, `GET …/:id/print-data`, `POST …/:id/print` (`{ submittedOn? }`), `POST …/:id/clear-notice` (`{ baseUpdatedAt }`), `POST …/clear-unprinted` (휴가원과 같음) |
| 공휴일·휴무일     | `GET /api/holidays?from&to&includeInactive`, `POST /api/holidays`, `DELETE …/:id`, `POST …/:id/restore`                                                                                                          |
| 설정·소속·구분·결재칸 | `GET`·`PUT /api/settings`, `GET`·`PUT /api/settings/footer-image` (`{ image, heightMm, align }`, `image` = PNG·JPG의 `data:` URL 1MB까지, `null` = 기본 이미지. `heightMm` 5~40 정수, `align` `left`·`center`·`right`), `/api/departments`·`/api/categories`·`/api/approval-roles` (`GET`, `POST`, `PUT …/:id`, `PUT …/order` (`{ ids }`), `DELETE …/:id`)                                                                         |
| 사용 현황·이력    | `GET /api/usage?year`, `GET /api/audit-logs?from&to&entity&entityId&employeeId&action&page&pageSize`                                                                                                                       |
| 시스템            | `GET /api/system/info`, `POST /api/system/update/check`·`/apply`, `PUT /api/system/nas-backup-dir`·`/backup-schedule`, `GET`·`POST /api/backups`, `POST /api/backups/restore`, `POST /api/backups/upload?name`, `GET /api/export.xlsx?year` |

## 핵심 규칙

- **휴가원**: 휴가사유·비상연락처는 필수입니다. 잔여 초과는 경고만 하고 저장합니다. 같은 직원의 다른 신청 상태 휴가나 같은 휴가원 항목끼리 기간이 겹치면 400(미리보기는 그 항목의 `error`), 겹치는 휴가가 생긴 취소 휴가원의 복구는 409입니다. 미리보기·출력·경고의 잔여는 제출일(`appliedOn`) 기준입니다. 작성·수정·미리보기에 `appliedOn`을 보낼 수 있고, 생략하면 새 휴가원은 작성한 날, 수정은 원래 제출일입니다. 기준은 다음과 같습니다: 제출일까지 받은 부여와 그 휴가원까지 낸 휴가원(낸 순서 = 제출일, 번호) + 이 휴가원. 누적·소진은 다음 해 사용도 셉니다. 이번 사용이 제출일 기준 휴가현황에 들지 않으면 `outside_balance_table` 경고입니다. 미차감(`noDeduct`)은 잔여에서 빼지 않고, 항목의 `manualMinutes`는 직접 입력한 사용 시간입니다. 수정과 수정 중 미리보기(`excludeRequestId`)는 휴가원에 저장된 근무 일정으로 검사·계산합니다. 출력(`POST …/print`)하면 양식의 숫자를 저장하고, 지금 계산과 다르면 휴가원의 `printChanged`가 `true`입니다 (출력 뒤 그 휴가원을 고쳤으면 `false`, 그때는 `updatedAt`이 `lastPrintedAt`·`noticeClearedAt`보다 뒤). `POST …/clear-notice`는 두 알림을 지웁니다: `noticeClearedAt`을 남기고 지금 숫자를 출력한 숫자로 저장하므로, 그 뒤에 또 바뀌면 다시 알립니다. 출력하지 않은 휴가원이면 `noticeClearedAt`만 남겨 `출력 안 함` 알림을 지웁니다.
- **시간외근무**: 적립할 휴가 종류는 대상자마다 고릅니다(`leaveTypeId`). 모두 저장할 때 부여 내역으로 적립하고(출력과는 무관), 취소하면 회수합니다. 부여일은 일반 = 근무일(근무 시작일), 사회복무요원·시상 = 지급일자입니다. 휴가원의 잔여에는 제출일까지 받은 부여만 들어갑니다. 적립된 부여는 부여 내역 API로 고칠 수 없습니다 (409). 일반의 제출일은 작성·수정이나 출력할 때 `submittedOn`으로 정합니다 (작성에서 생략하면 미제출, 수정에서 생략하면 그대로, 출력에서 생략하면 저장된 날·없으면 오늘). 미제출 신청서의 제출일을 `PUT …/submitted-on`으로 고치면 409, 사회복무요원·시상이면 400입니다.
- **공휴일·휴무일**: 추가·삭제·복구 뒤 아직 끝나지 않은 휴가원을 다시 계산해 `recalculated`로 돌려줍니다. `source='auto'`는 서버를 켤 때 구글 캘린더에서 가져온 행입니다 (지우면 숨김, 복구 가능, 지운 날은 다시 가져오지 않음).
- **휴가 종류**: 기록이 있는 종류의 잔여 방식(소멸일·기간 포함)은 `confirmRuleChange: true`를 함께 보내야 바뀝니다 (없으면 409). 바꾸기 전에 `POST …/rule-preview`에 수정과 같은 본문을 보내면 저장하지 않고, 오늘 기준으로 잔여나 소멸 예정이 달라지는 직원의 지금(`before`)·바꾼 뒤(`after`) 잔여를 돌려줍니다. 한 직원에게 보이는 이름이 같은 종류가 둘 이상 적용되면 409. 순서 바꾸기(`PUT …/order`)는 영구 삭제되지 않은 종류(비활성 포함) 전부의 id를 새 순서대로 보내고, 서버가 1부터 다시 매깁니다. 빠지거나 겹친 id가 있으면 409. 소속·구분의 `PUT …/order`도 같습니다 (목록 전부).
- **영구 삭제**: 비활성인 직원·휴가 종류, 취소된 휴가원(삭제된 직원의 휴가원은 상태와 관계없이)만 지울 수 있습니다. 기록이 있으면 `confirmName`이 이름과 같아야 하고, 지우기 직전에 `pre-delete` 백업을 만듭니다.
- **복구**: `restore`·`upload` 모두 지금 데이터를 백업한 뒤 서버를 다시 시작합니다 (종료 코드 76). leave-flow DB가 아니거나 더 새 버전의 DB면 400.
