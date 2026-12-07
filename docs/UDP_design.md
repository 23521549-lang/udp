# UDP — Technical Design Document (v4.0)

**Configurable DevOps Platform with Integrated Feature Flags and Progressive Delivery**
**Khóa luận tốt nghiệp — Khoa Mạng máy tính và Truyền thông, UIT**

---

## Table of Contents

1. [Tổng quan hệ thống](#1-tổng-quan-hệ-thống)
2. [Database Design](#2-database-design)
3. [Backend Module Structure](#3-backend-module-structure)
4. [Cloud Adapter Interface](#4-cloud-adapter-interface)
5. [Domain Adapter](#5-domain-adapter)
6. [Feature Flag Service Design](#6-feature-flag-service-design)
7. [Progressive Delivery Design](#7-progressive-delivery-design)
8. [Business Logic — 6 Luồng nghiệp vụ](#8-business-logic--6-luồng-nghiệp-vụ)
9. [API Endpoints tổng hợp](#9-api-endpoints-tổng-hợp)
10. [Frontend Design](#10-frontend-design)
11. [Golden Path Template](#11-golden-path-template)
12. [Bảo mật và Multi-tenancy](#12-bảo-mật-và-multi-tenancy)
13. [Testing Strategy](#13-testing-strategy)
14. [Kế hoạch đánh giá thực nghiệm](#14-kế-hoạch-đánh-giá-thực-nghiệm)
15. [Chiến lược hạ tầng và chi phí](#15-chiến-lược-hạ-tầng-và-chi-phí)
16. [Giới hạn đã biết](#16-giới-hạn-đã-biết)
17. [Hướng phát triển tương lai](#17-hướng-phát-triển-tương-lai)

---

## 1. Tổng quan hệ thống

### 1.1 Mục tiêu

Xây dựng một nền tảng DevOps-as-a-Service (Configurable DevOps Platform — CDP) cho phép developer:

- Tự chọn cloud triển khai (AWS/GCP/Azure) theo mô hình **BYOC** (Bring Your Own Cloud) hoặc **Managed**
- Tự cấu hình hệ thống DevOps bằng cách **bật/tắt domain** và **chọn tool** qua self-service portal
- Sử dụng **Feature Flags** và **Progressive Delivery** tích hợp sẵn trong portal — không cần tool ngoài

Đề tài giải quyết khoảng trống: các IDP hiện tại (Backstage, Port, Cortex) gắn với 1 bộ công cụ/1 cloud cố định; các feature flag platform (Unleash, LaunchDarkly) tách biệt khỏi IDP. UDP kết hợp cả tính **configurable/pluggable theo domain** và **tích hợp sâu feature flags + progressive delivery**.

#### Ba đóng góp kỹ thuật được tuyên bố

> **Nguyên tắc phát biểu (v4):** không tuyên bố "đầu tiên" hay "chưa nền tảng nào". Mỗi đóng góp được phát biểu dưới dạng *khoảng trống cụ thể còn lại sau khi trừ đi công trình liên quan*, kèm phép đo ở §14 chứng minh khoảng trống đó được lấp. Lý do: LaunchDarkly Guarded Rollouts (ra mắt 05/2024), GrowthBook Safe Rollouts, Statsig Safeguards, Unleash Safeguards và Bucketeer đều đã tự rollback flag theo metric; mô hình `provides / requires / conflicts` đã có trong Debian/RPM và OAM. Một tuyên bố "đầu tiên" sẽ bị bác bằng một slide.

| # | Đóng góp | Công trình liên quan đã làm được gì | Khoảng trống UDP lấp và phép đo |
| - | -------- | ----------------------------------- | ------------------------------- |
| **C1** | **Guarded rollout ở tầng feature flag, hợp nhất với canary mức service trong cùng một control loop** — canary analysis chạy trên *variant của feature flag* (không cần deploy) hoặc trên *version của pod*, do cùng một reconciler, cùng `RolloutSession`, cùng `MetricsProvider`, cùng cơ chế intent/override/audit xử lý (§7) | LaunchDarkly Guarded Rollouts, GrowthBook Safe Rollouts, Statsig Safeguards, Unleash Safeguards (v8), Bucketeer Auto Operation đã đóng vòng lặp metric → rollback ở tầng flag. Tất cả lấy tín hiệu từ **event của SDK hoặc data warehouse của chính vendor**; phần lớn là thương mại; **không nền tảng nào đồng thời điều khiển canary mức pod version**. Flagger/Argo Rollouts chỉ làm mức pod version | (1) Tín hiệu lấy từ **observability sẵn có của hạ tầng** (OpenTelemetry semconv + Prometheus) qua OpenFeature hook vendor-neutral, app không phải gửi event vào nền tảng flag; (2) **một control loop cho hai trục** "version của pod" và "variant của flag" với cùng ngưỡng, cùng intent, cùng audit; (3) mã nguồn mở, self-hosted, nằm trong control plane IDP. Phép đo: **E5** (MTTD/MTTR flag-level vs service-level udp-driven vs tool-driven trên cùng kịch bản lỗi, tham số phân tích cân bằng), **E6**, **E14** (chi phí cardinality theo số flag đang rollout) |
| **C2** | **Capability-based composition cho Domain Adapter** — mỗi adapter khai báo `provides` / `requires` (`anyOf`, `recommends`) / capability độc quyền; validator duyệt đồ thị để chặn tổ hợp không hợp lệ, sinh thứ tự deploy/teardown, truyền và **rebind** `CapabilityBinding` (§5.3) | Mô hình `Provides / Requires / Conflicts / alternatives` là của package manager (Debian Policy ch.7, RPM); OAM/KubeVela có `conflictsWith` cho trait; Kratix có `requiredPromises`; Humanitec suy dependency từ resource graph; Helm có chart dependencies | Áp dụng ngữ nghĩa đó cho **tổ hợp tooling của IDP** với ba điểm khác: (1) capability là ràng buộc *giữa các domain tooling* (mesh, metrics, registry…) chứ không phải giữa workload/resource; (2) cùng một đồ thị vừa chặn cấu hình sai, vừa sinh thứ tự deploy/teardown, vừa truyền **endpoint thật** sang adapter phụ thuộc lúc chạy và **rebind** khi provider đổi (đổi Prometheus sang Datadog thì Flagger được cấu hình lại); (3) lỗi validator ánh xạ thành **hành động trên UI**. Phép đo: **E8** (property-based với oracle độc lập + mutation testing) và **E1** — số file phải sửa **ngoài** thư mục adapter: thêm một tool vào domain đã có là **0**, và con số này không phải kết quả của một lần thí nghiệm mà là **bất biến được CI cưỡng chế** (I28, §13.3); thêm một domain mới là **1** (khai domain trong `packages/config/src/domains.ts`), thêm **1** nữa nếu nó cần capability chưa có — nói ra thay vì làm tròn xuống 0 (§5.3, **[v4.12, Plan #64]**). Danh sách domain nằm ở bảng tham chiếu `domain_catalog` chứ không phải enum trong DDL, nên thêm domain không cần migration |
| **C3** | **Ngữ nghĩa thất bại làm hợp đồng của adapter** — hợp đồng giữa control plane và adapter được định nghĩa bằng **máy trạng thái có điểm khôi phục xác định tại mọi điểm crash**, và bằng nguyên tắc **nguồn sự thật nằm bên ngoài**: tag trên chính tài nguyên cloud với Cloud Adapter, trạng thái thật trên cluster với Domain Adapter. Sổ sách của UDP là *gợi ý về thứ tự*, không phải nguồn sự thật (ADR-08, §4, §5.2) | Terraform và Pulumi giải resume-sau-crash bằng **state file**: một hiện vật ngoài, có khóa, mà chính nó là nguồn lỗi kinh điển (tranh chấp lock, drift, hỏng state, `import` thủ công). Crossplane đặt state trong etcd và reconcile liên tục. Helm giữ release state trong Secret của cluster. Cả bốn đều giả định **ta sở hữu state** | Giả định "ta sở hữu state" vỡ trong control plane multi-tenant: provision vào **tài khoản của người khác**, khách sửa tài nguyên ngoài luồng, không giữ được lock xuyên suốt thao tác 20 phút, một state file **mỗi tenant** là thêm một kho bí mật phải bảo vệ, và một phần tài nguyên **do Kubernetes sinh ra** (ELB, ENI, EBS) không nằm trong bất kỳ state file nào nhưng chặn `DeleteVpc`. UDP đảo nguồn sự thật và **định nghĩa hành vi khôi phục cho từng điểm crash** thay vì cho từng loại tài nguyên. Phép đo: **E15** (ma trận crash, đối chứng trực tiếp Terraform và Pulumi), **E16** (ma trận drift, đối chứng Helm và Argo CD), **E1** (effort, có đóng băng interface bằng git tag) |

> **Ranh giới giữa C2 và C3 — câu hỏi đầu tiên hội đồng sẽ hỏi:** C2 trả lời *"cái gì ghép được với cái gì, theo thứ tự nào"* (composition); C3 trả lời *"chuyện gì xảy ra khi một thao tác bị cắt ngang, áp dụng một nửa, hoặc không xác minh được"* (failure). Hai câu hỏi độc lập: một tổ hợp hợp lệ vẫn có thể hỏng giữa chừng, và một adapter đơn lẻ không có ràng buộc capability nào vẫn cần ngữ nghĩa khôi phục. C2 được kiểm bằng validator và đồ thị; C3 được kiểm bằng cách **giết tiến trình ở từng điểm** rồi xem hệ thống hội tụ về đâu.
>
> **Và cả ba đóng góp là cùng một nguyên tắc:** *hệ thống đúng nhờ trạng thái bền vững nằm ở nơi sự thật vốn đã ở đó, không nhờ một hiện vật điều phối mà ta phải tự duy trì.* C1 lấy tín hiệu từ observability của chính hạ tầng thay vì event gửi về pipeline của vendor; C2 lấy thứ tự deploy từ khai báo trong chính adapter thay vì danh sách cứng trong orchestrator; C3 lấy trạng thái provisioning từ tag trên chính tài nguyên thay vì state file; ADR-05 lấy tính đúng đắn từ hàng trong bảng thay vì từ `NOTIFY`. Đây là luận điểm chung của khóa luận, không phải bốn quyết định rời rạc.

> **So sánh với công trình liên quan** — phần Related Work của khóa luận phải nêu delta với hai nhóm: (a) *IDP / platform orchestrator*: **Backstage**, **Port**, **Humanitec**, **Kratix**, **KubeVela / OAM**, **Radius**, **Otomi (Akamai App Platform)**, **Devtron**, **Qovery / Northflank**, **Score**; (b) *feature flag có guarded rollout*: **LaunchDarkly Guarded Rollouts**, **GrowthBook Safe Rollouts**, **Statsig Safeguards**, **Unleash Safeguards**, **Bucketeer**, **Harness FME**, và **flagd + OFREP** (OpenFeature reference implementation). Bảng đối chiếu ở §14.3 phải ghi ngày tra cứu và tách cột cho từng sản phẩm.

### 1.2 Kiến trúc 3 Service

```mermaid
graph TD
    FE["UDP PORTAL\nReact 18 + TypeScript\nTanStack Router + React Query + Zustand\nAuth / Project Wizard / Domain Config\nFeature Flags / Rollout Dashboard"]

    S1["Service 1: udp-core-backend\nModular Monolith — Node.js + TypeScript + Express\nAuthModule · ProjectModule · CredentialModule\nDomainConfigModule · CloudAdapterModule\nDomainAdapterModule · RolloutModule\nDeploymentModule · AdminModule · WebhookModule"]

    S2["Service 2: udp-feature-flag-service\nMicroservice — Node.js + TypeScript + Express\nflag/ · rule/ · evaluation/\nsdk/ · cache/ · internal/"]

    S3["Service 3: udp-progressive-delivery-controller\nBackground Worker — Node.js + TypeScript\nreconciler/ · strategies/\ntraffic/ · metrics/ (MetricsProvider)\nNhieu replica chay song song (lease + FOR UPDATE SKIP LOCKED, ADR-05), poll DB every 5s"]

    DB[("PostgreSQL\nShared — 1 instance\n+ pg-boss job queue\n+ LISTEN/NOTIFY pub-sub")]

    K8S["Kubernetes Cluster\nEKS / GKE / AKS"]

    PROM["Prometheus\n(trong cluster cua tenant)"]

    APP["Developer Application\nOpenFeature SDK\nLocal evaluation less than 1ms\nSSE subscription for updates"]

    FE -->|"HTTP + httpOnly Cookie\nCSRF protected"| S1
    S1 -->|"HTTP internal"| S2
    S1 -->|"Prisma ORM"| DB
    S1 -->|"K8s API: workload manifest\n(Deployment / Rollout) trong namespace env\nbound SA token 1h (ADR-06)"| K8S
    S2 -->|"Prisma ORM"| DB
    S2 -->|"SSE push on flag change\nauthenticated by SDK key"| APP
    S2 -->|"outbox ConfigChangeLog + con tro config_version\nNOTIFY chi de danh thuc"| DB
    S3 -->|"Prisma ORM\n+ lease: FOR UPDATE SKIP LOCKED (ADR-05)"| DB
    S3 -->|"K8s API: VirtualService / TrafficSplit,\npromote-abort Rollout (khong sua spec.template)"| K8S
    S3 -->|"MetricsProvider qua API-server service proxy\nPromQL / Datadog API"| PROM
    S3 -->|"POST /internal/clusters/:id/token\nlay bound SA token, khong giai ma credential"| S1
    S1 -->|"MetricsProvider.probe()\ncung package @udp/metrics-provider"| PROM
    S3 -->|"[v4.4] POST /internal/rollouts/:id/track (probe pha 2)"| S2
    S3 -->|"PATCH /internal/rules/:id + If-Match version\ndieu khien phan tram cua flag-level rollout"| S2
    APP -->|"SERVER key: GET /sdk/config + SSE delta + POST /sdk/stats\nCLIENT key: POST /ofrep/v1/evaluate/flags (OFREP)"| S2
```

| Service                               | Pattern           | Stack                          | Vai trò                                                  |
| ------------------------------------- | ----------------- | ------------------------------ | -------------------------------------------------------- |
| `udp-core-backend`                    | Modular Monolith  | Node.js + TypeScript + Express | Orchestrator chính, FE chỉ giao tiếp với service này     |
| `udp-feature-flag-service`            | Microservice      | Node.js + TypeScript + Express | Quản lý flag, evaluate targeting rule, latency < 1ms     |
| `udp-progressive-delivery-controller` | Background Worker | Node.js + TypeScript           | Reconciliation loop, poll metrics, auto promote/rollback |

**Database dùng chung:** PostgreSQL (1 instance). Quy tắc writer (v4, làm rõ):

- Bảng **có UPDATE** có **đúng một service được quyền ghi**, hoặc chia theo cột như `RolloutSession`.
- Bảng **append-only** (`AuditLog`, `DeploymentEvent`, `ConfigChangeLog`) cho phép **nhiều service INSERT trực tiếp trong transaction của chính mình**. Lý do: v3 bắt Service 2 ghi audit "qua API của Service 1" — đó là dual-write: thay đổi flag thành công nhưng gọi API thất bại thì mất audit, hoặc gọi trước rồi transaction rollback thì audit sai. Đúng bài toán ADR-02 tránh. **[v4.1]** Append-only nghĩa là không ai SỬA hay XOÁ tuỳ ý; riêng `ConfigChangeLog` được dọn dòng quá 7 ngày (§2.2), và không role nào có `DELETE` trên nó — Service 2 dọn qua hàm `udp_prune_config_change_log` (`SECURITY DEFINER`, retention cố định trong hàm), nên quyền được cấp đúng bằng "xoá dòng quá hạn", không hơn. **[v4.5]** Hiện thực đầu tiên của nguyên tắc này cho `AuditLog`: audit của Luồng 4 do S2 ghi trong transaction của thay đổi flag (**I40**).
- Quy tắc được **cưỡng chế bằng Postgres role** (`udp_s1`, `udp_s2`, `udp_s3`) với `GRANT` theo bảng và **column-level GRANT** cho `RolloutSession`. Mỗi service nối bằng **chuỗi kết nối riêng mang role của chính nó** (`DATABASE_URL_S1`…), và khẳng định `current_user` lúc khởi động rồi mới mở cổng (**[v4.12, Plan #64]** role sai ném `DbIdentityMismatchError` và log nói "danh tính kết nối database sai"; mọi lỗi khác lúc đó — TLS, DNS, hết giờ — log là "không kết nối được database", không bị dán nhãn danh tính) — nếu không, chuỗi kết nối rơi về owner sẽ làm toàn bộ GRANT vô nghĩa mà không có gì báo. Quyền đăng nhập cấp bằng `pnpm db:service-login`, không nằm trong migration, để mật khẩu không vào lịch sử kho mã; bất biến I22 (§13.3) đọc `information_schema.role_table_grants` và so với ma trận dưới đây, thay vì chỉ "kiểm tra trong code review". **[v4.1]** I22 phủ cả **hàm `SECURITY DEFINER`**: hàm như vậy chạy bằng quyền của owner, nên một hàm quên `REVOKE ... FROM PUBLIC` là một đường ghi mà bảng quyền trên bảng không nhìn thấy — đã đo trên Supabase: hàm mới trong schema `public` mặc định cho cả `anon` EXECUTE qua `PUBLIC`.

| Bảng | Writer | Reader |
| ---- | ------ | ------ |
| `User`, `ProjectMember`, `Project`, `CloudCredential`, `DomainConfig`, `CapabilityBinding`, `CapabilityPreference`, `Environment` (trừ hai cột `config_version` và `config_hash`), `ProvisioningJob`, `ProvisionedResource`, `RefreshSession`, `IdempotencyKey`, **[v4.11, Plan #55]** `Team`, `TeamMember`, `ProjectTeamGrant`, `Invitation`, **[v4.12, Plan #61 61d-2a]** `WebhookTokenUse` (append-only: `SELECT` + `INSERT`, không `UPDATE` vì một hàng là bằng chứng "token này đã tiêu", không `DELETE` vì dọn đi qua `udp_prune_webhook_token_uses` với retention viết cứng trong thân hàm) | Service 1 | S2 (`Project`, `Environment`), S3 (`Project`, `DomainConfig`, `CapabilityBinding`). S3 **không** đọc `CloudCredential`: quyền vào cluster được cấp qua endpoint nội bộ của S1 (ADR-06). S2 và S3 **không** có quyền nào trên `WebhookTokenUse`, kể cả `SELECT`: bảng mang mã định danh của token, cùng lập luận với `RefreshSession` |
| `Environment.config_version`, `FeatureFlag`, `FlagVariant`, `FlagEnvConfig`, `FlagTargetingRule`, `Segment`, `SdkKey`, `FlagEvaluationStat`, `FlagEvaluationStatDaily`, `ConfigChangeLog` | Service 2 | S1 (hiển thị), S3 (đọc rule đang rollout). **Một ngoại lệ có chủ đích:** để dùng làm kill-switch **chỉ** khi Service 2 không phản hồi (nhánh `DEPENDENCY_DOWN`, §7.6), S3 được cấp **đúng bốn quyền hẹp**, không hơn: `UPDATE` mức cột trên `flag_targeting_rules.serve`, `UPDATE` mức cột trên `environments.config_version` và `config_hash`, `INSERT` trên `config_change_log`, và **[v4.3]** `UPDATE` mức cột trên `flag_env_configs.updated_at` — kill-switch đẩy mốc optimistic lock như đường ramp của S2, để người đang mở danh sách rule từ trước nhận 409 thay vì lưu đè baseline vừa đặt. Ba quyền đầu là **tối thiểu để chạy được kỷ luật transaction của ADR-05** — thiếu quyền cấp version thì S3 ghi `serve` mà replica của S2 không bao giờ thấy, tức là kill-switch im lặng không có tác dụng. Không có ngoại lệ này thì hành động *an toàn* nhất của hệ thống lại phụ thuộc vào availability của một service khác. S3 vẫn phải theo đúng kỷ luật transaction của ADR-05 (khóa `Environment` trước, ghi outbox cuối) để replica của S2 lan truyền đúng khi hồi phục. Bất biến I30 |
| `RolloutSession` | **Chia theo cột**: S1 tạo hàng và ghi các cột cấu hình; **[v4.4]** lúc INSERT (và chỉ lúc đó), S1 đặt giá trị KHỞI TẠO của hai nhóm cột của S3 — `current_traffic_percentage = baseline_percentage` (traffic thật đang ở đó) và **lease khai sinh** `claimed_by = 's1-create:<uuid>'`, `claimed_until = now + birthLeaseSeconds` (đồng hồ của S1, không của database — INSERT qua Prisma giữ nguyên hình dạng lỗi P2002 mà `uniqueViolationIndexOf` đọc; lệch đồng hồ chỉ ăn vào biên 15 giây, hết biên thì bù trừ rơi sang huỷ bằng intent; **[v4.x — Plan #61 61d-1]** biên đó lần đầu được ĐO: 02/10/2026, máy dev so với Supabase `ap-southeast-1` lệch 1 567 ms, tức ~10% của biên và theo chiều an toàn (app chạy NHANH hơn database ⇒ lease khai sinh hết hạn muộn hơn). Chiều ngược lại, cùng độ lớn, không có gì chặn: app chậm hơn database thì lease khai sinh trông như đã hết hạn sớm và S3 claim được session TRONG cửa sổ mà S1 đang gọi sang S2. Biên còn đủ, nhưng độ lệch phải được theo dõi, không được giả định bằng 0) (S3 không claim được session trong lúc S1 gọi track sang S2, nên S1 bù trừ bằng DELETE chắc chắn không đụng thứ S3 đã chạm, §8.5) — rồi không bao giờ UPDATE chúng; S3 là writer duy nhất của `status`, `current_traffic_percentage`, `fail_reason`, `last_decision`, `last_step_at`, `claimed_by`, `claimed_until`, `version` | **[v4.1]** S2 **đọc đúng năm cột** — `id`, `targeting_rule_id`, `status`, `version`, `claimed_until` — để `PATCH /internal/rules/:id` kiểm lease (T12) và so fencing token (I23) trong **một** truy vấn. **[v4.3]** Thêm cột thứ sáu `flag_env_config_id`: `track` nhận id session và phải biết flag nào, và `untrack` (theo env-config) bỏ qua khi config còn session đang chạy (§6.6). Chỉ SELECT. Bản trước định lưu thêm một `rollout_lock` trên rule; bỏ, vì `RolloutSession.version` đã **là** fencing token, và một bản sao trên rule sẽ ôi thiu đúng ở nhánh kill-switch §7.6 — S3 ghi thẳng `serve` mà không có quyền ghi cột đó |
| `RolloutEvent` | S1 ghi `is_intent = true`; S3 ghi `is_intent = false` | **[v4.2]** S3 có thêm `UPDATE` mức cột trên `rollout_events.processed_at`, và trigger writer chỉ cho đặt nó **trên hàng intent, một lần, từ NULL sang khác NULL** — S3 đánh dấu intent đã xử lý trong cùng transaction với hiệu lực của nó, nên không có cửa sổ "intent chạy hai lần" và cũng không có đường sửa lại lịch sử |
| `AuditLog`, `DeploymentEvent` | **Append-only, nhiều writer**: S1, S2, S3 đều INSERT trực tiếp | |
| `DomainCatalog` **[v4.12, Plan #64]** | **Owner**, không service nào: `syncDomainCatalog` (`@udp/db`) ở job `udp-migrate` (luôn chạy) và ở seed — dữ liệu nền tảng, không phải dữ liệu tenant (§2.2) | S1, S2, S3 (`SELECT`) |

> **Quy ước ghi `RolloutSession` / `RolloutEvent`** (vá tranh chấp writer): Service 1 chỉ được **tạo** session và **ghi RolloutEvent mang `is_intent = true`** (ý định của người dùng). Service 3 là bên duy nhất được **cập nhật trạng thái** và ghi event thực thi. Manual override từ Portal không apply K8s trực tiếp mà chỉ ghi *intent event*; Service 3 nhìn thấy intent ở vòng reconcile kế tiếp (≤ 5s, hoặc tức thì qua `NOTIFY rollout_intent`) và là bên duy nhất điều khiển traffic. Nhờ vậy chỉ tồn tại **một writer duy nhất tới đối tượng điều khiển traffic**, loại bỏ race giữa S1 và S3.

> **Ai được chạm vào Kubernetes (v4, làm rõ ADR-01):** ba bên ghi vào cluster nhưng **không bao giờ cùng một loại đối tượng**. (1) Service 1 chỉ ghi *workload manifest* — `Deployment` hoặc `Rollout` (image tag, replicas, env var) — khi CI/CD webhook tới (§8.3), chỉ trong namespace của environment, và không bao giờ sửa `spec.strategy` hay trạng thái rollout. (2) Service 3 chỉ ghi *đối tượng điều khiển traffic* (`VirtualService`, `TrafficSplit`, canary annotation của Ingress) và chỉ gọi `promote` / `abort` / `retry` trên `Rollout` — không bao giờ sửa `spec.template`. (3) Domain adapter (chạy trong worker pg-boss của Service 1) ghi *tooling* — Helm release, operator CR — ở namespace hệ thống `udp-system` hoặc namespace env. Bất biến I5 và I25 (§13.3) kiểm ba tập đối tượng này rời nhau bằng cách đối chiếu audit log của API server.

### 1.3 Lý do chọn kiến trúc này

**Tại sao Modular Monolith cho Service 1:**

- Code tổ chức theo module độc lập (giống microservices về mặt thiết kế)
- Deploy chung 1 process — đơn giản hóa vận hành và triển khai cho nhóm phát triển nhỏ
- Dễ tách thành microservices thật sau này nếu cần scale
- Backstage (nền tảng tham chiếu chính) dùng cùng pattern này theo mặc định

**Tại sao tách Feature Flag Service thành service riêng:**

- App của developer gọi SDK hàng triệu lần/ngày → cần latency < 1ms per evaluation
- Nếu chung process với Cloud Adapter (tác vụ nặng như provision cluster), timeout 1 bên ảnh hưởng bên kia
- Cần scale độc lập khi lượng flag evaluation tăng

**Tại sao tách Progressive Delivery Controller thành worker riêng:**

- Cần chạy liên tục (reconciliation loop), không phải HTTP request/response cycle
- Poll metrics định kỳ, không phụ thuộc FE trigger
- Pattern Background Worker phù hợp hơn HTTP Server cho use case này

### 1.4 Các quyết định kiến trúc then chốt (ADR)

#### ADR-01 — Ai là control loop của Progressive Delivery?

**Vấn đề:** Flagger và Argo Rollouts *bản thân chúng* đã là control loop: chúng tự query metrics, tự quyết định promote/rollback, tự ghi đè trọng số traffic. Nếu Service 3 cũng làm đúng những việc đó trên cùng một `VirtualService`, hai controller sẽ ghi đè lẫn nhau mỗi vòng lặp — trọng số traffic dao động không xác định, và một rollback có thể bị controller kia promote ngược lại.

**Quyết định:** phân chia theo `rollout_scope`, **không bao giờ để hai control loop cùng điều khiển một tài nguyên**.

| `rollout_scope` | Ai quyết định | Ai chạm vào K8s | Vai trò của Flagger / Argo Rollouts |
| --------------- | ------------- | --------------- | ----------------------------------- |
| `SERVICE_LEVEL` (canary theo image version) | Tùy `controlMode` | Argo Rollouts / Flagger | Là *chủ sở hữu* việc thực thi routing. Service 3 **sinh CR**, **đọc status**, **mirror sang RolloutSession** để Portal hiển thị, và **gửi lệnh** promote/abort. **[v4.11, Plan #51, D-P40]** Spec của CR do **Service 1** ghi (`udp-workload`, cùng lúc với image mới), Service 3 chỉ ghi `rollouts/status` và route header — §12.2 không cho `udp-traffic` sửa spec |
| `FLAG_LEVEL` (canary theo variant của feature flag) | **Service 3 (UDP)** | Service 3 → gọi Service 2 để đổi `percentage` của targeting rule | **Không tham gia.** Không có pod version mới nào để Flagger theo dõi — cùng một binary, khác nhánh flag. Đây là vùng công cụ hiện có không phủ được, và là đóng góp **C1** |

**Hai `controlMode` cho `SERVICE_LEVEL`:**

| `controlMode` | Cơ chế | Khi nào dùng |
| ------------- | ------ | ------------ |
| `tool-driven` (mặc định) | Argo Rollouts `AnalysisTemplate` / Flagger `Canary` tự phân tích và tự promote. Service 3 **read-only**: chỉ đọc `status.currentStepIndex`, `status.phase` để mirror vào `RolloutSession`. Manual override được chuyển tiếp qua Argo Rollouts API (`promote` / `abort`) | Người dùng đã quen công cụ chuẩn, muốn hành vi giống hệt production thực tế |
| `udp-driven` | Rollout CR được sinh với **`pause: {}` vô hạn ở mọi step** và **không có `analysis`**. Service 3 là bên duy nhất phân tích metrics và gọi `promote` từng bước | Khi cần thresholds/metrics tùy biến vượt ngoài `AnalysisTemplate`, hoặc khi so sánh đối chứng trong phần đánh giá §14 |

Bất biến bắt buộc: **`udp-driven` ⇒ CR không được chứa khối `analysis`; `tool-driven` ⇒ Service 3 không được gọi bất kỳ API ghi nào lên CR ngoài `promote`/`abort` do người dùng bấm.** Bất biến này được kiểm tra bằng test tích hợp (§13).

#### ADR-02 — Async job phải bền vững qua restart

**Vấn đề:** provisioning EKS/GKE/AKS mất 10–20 phút. Nếu `udp-core-backend` restart giữa chừng, job chạy trong bộ nhớ tiến trình sẽ biến mất: project kẹt vĩnh viễn ở `PROVISIONING`, và tài nguyên cloud đã tạo trở thành **orphan resource tiêu tiền của developer**.

**Quyết định:** dùng **pg-boss ≥ 12** (job queue chạy trên chính PostgreSQL đã có — không thêm hạ tầng mới) kết hợp ba bảng: `ProvisioningJob` lưu **state machine tường minh** có lease/fencing, `ProvisionedResource` là **sổ tài nguyên ghi trước khi gọi cloud**, và `pgboss.job` là cơ chế thực thi. Chi tiết ở §8.1 và §2.2.

**Vì sao không tự viết hàng đợi:** bảng `ProvisioningJob` đã mô hình hóa đủ trạng thái nghiệp vụ, nên thoạt nhìn pg-boss có vẻ thừa. Nhưng vì pg-boss chạy trên **chính database này**, việc đưa job vào hàng đợi và ghi bản ghi nghiệp vụ vẫn nằm gọn trong **một transaction** — không phát sinh bài toán ghi kép. Đổi lại, ta có sẵn backoff lũy thừa, dead-letter, singleton job, job hẹn giờ, archive và **heartbeat cho job dài** — những thứ tự viết sẽ tốn nhiều ngày và tự sinh lỗi.

> **Điều kiện về ORM (v4):** `boss.send()` chỉ chạy được trong cùng transaction với Prisma qua `fromPrisma(tx)` khi dùng **Prisma ≥ 7 với `@prisma/adapter-pg`** (driver adapter). Tech stack §1.5 cố định hai phiên bản này. Nếu vì lý do nào đó phải dùng Prisma cũ hơn, claim "một transaction" không còn đúng và phải chuyển sang outbox (`ProvisioningJob` là outbox, một relay đọc và gọi `boss.send()`).

**Năm điều kiện bắt buộc khi cấu hình pg-boss** (thiếu bất kỳ điều nào đều dẫn tới lỗi thật):

| # | Điều kiện | Hậu quả nếu bỏ qua |
| - | --------- | ------------------- |
| 1 | Chạy chế độ **polling** (mặc định của pg-boss; `useListenNotify` tắt), cấp cho pg-boss chuỗi kết nối **trực tiếp** `DATABASE_URL_DIRECT` | `useListenNotify` không chạy qua PgBouncer transaction mode; `migrate` / `supervise` của pg-boss gồm nhiều statement nên an toàn nhất là không đi qua pooler (ADR-05) |
| 2 | Job dài dùng **heartbeat của pg-boss**: `heartbeatSeconds` ≈ 300, worker gọi `touch()` mỗi 30 giây; **không** đặt `expireInSeconds` khổng lồ và **không viết reaper riêng** | pg-boss không thể hủy một Promise đang chạy trong Node, nên job "hết hạn" bị giao lại cho worker khác **trong khi worker đầu vẫn chạy** ⇒ hai cluster trên tài khoản BYOC. v3 có `stale-job-reaper.ts` tự viết chạy song song với cơ chế của pg-boss — hai reaper cạnh tranh có thể tạo hai job pg-boss cho một `ProvisioningJob`. v4 bỏ reaper; `ProvisioningJob.heartbeat_at` chỉ để hiển thị |
| 3 | Cấp **schema riêng** `pgboss`, khai báo để Prisma không báo drift | Lịch sử migration không còn phản ánh đầy đủ cấu trúc database; nâng cấp pg-boss kéo theo migration nội bộ ngoài tầm kiểm soát |
| 4 | Viết **job đối soát** giữa `pgboss.job` và `ProvisioningJob` | pg-boss đánh dấu `failed` sau khi hết lượt retry trong khi `ProvisioningJob.state` vẫn là `CLUSTER`, khiến Portal hiển thị "đang tạo cluster" vĩnh viễn. Quy ước: **`ProvisioningJob` là nguồn sự thật nghiệp vụ**, pg-boss chỉ là cơ chế thực thi |
| 5 | **Lease + fencing trên chính `ProvisioningJob`** (`claimed_by`, `claimed_until`, `version`; mọi UPDATE đều `WHERE version = $expected`) và **sổ tài nguyên ghi trước khi gọi cloud** (`ProvisionedResource` với `idempotency_key UNIQUE`, `status = CREATING`, cập nhật `provider_id` sau khi API trả về) | Worker A mất kết nối database 5 phút nhưng **vẫn gọi được AWS**; pg-boss giao job cho B; A tỉnh lại ghi đè cả mảng `created_resources` (JSONB) và tạo tiếp tài nguyên. `idempotencyKey` chỉ cứu được API có token (EKS `clientRequestToken` có; EC2 `CreateVpc` / `CreateSubnet` không có), nên khi resume adapter phải **tra cứu theo tag `udp.*` + `idempotency_key` trước khi tạo**. Sổ ghi trước cũng đóng lỗ hổng "API cloud thành công nhưng process chết trước khi ghi sổ" của v3 |

> **[v4.10] Hai mệnh đề được thêm vào điều kiện 5 sau khi hiện thực và chạy lưới tầng 2.**
>
> **(a) `fence.assert()` phải kiểm cả HẠN, không chỉ `version` và người giữ.** Bản v4.9 nói
> "mọi UPDATE đều `WHERE version = $expected`", và điều đó chỉ chặn được worker cũ **sau khi**
> đã có worker mới giành job. Khoảng giữa hai mốc — lease của A đã hết hạn nhưng chưa ai
> lấy — là một khoảng A vẫn "hợp lệ" theo `version`, trong khi job đã bỏ ngỏ cho người
> khác. Đó đúng là nửa đầu của chính kịch bản ở cột bên phải: A mất kết nối database
> nhưng **vẫn gọi được AWS**. Nên A phải dừng **ngay khi hết hạn**, không phải khi có
> người lấy.
>
> **(b) Worker hoàn thành phải NHẢ lease.** Giữ tới hết `claimed_until` sau khi đã xong
> nghĩa là project bị khoá thêm tới 300 giây mà không ai làm gì — và với một lượt
> provision gồm nhiều job nối tiếp thì đó là một dây chừng đợi cộng dồn. Phát hiện lúc
> 37 trong 40 ô của lưới tầng 2 đỏ với "không giành được lease".

> Ràng buộc tương tự cũng áp dụng cho số đếm retry: pg-boss có `retryLimit` riêng, `ProvisioningJob.attempt` chỉ để hiển thị và đối soát — không dùng làm điều kiện dừng.

#### ADR-03 — Ranh giới tin cậy của SDK endpoint và hai chế độ đánh giá

**Vấn đề:** `projectId` là UUID xuất hiện trong URL Portal và trong file config app của developer — nó **không phải bí mật**. Nếu `/sdk/flags?projectId=...` chỉ dựa vào nó thì bất kỳ ai biết projectId đều đọc được toàn bộ rule targeting, bao gồm **danh sách userId thật** (dữ liệu cá nhân).

v3 giải bằng SDK key gắn `(project, environment)`, và với key dùng ở trình duyệt thì gửi rule "đã lược PII" (hash userId, bỏ rule `sensitive`). Rà soát lại cho thấy cách đó **vẫn rò và còn sai kết quả**: (a) SDK phải có salt để hash `targetingKey`, nên salt là public và userId dạng email hay số tuần tự bị dictionary attack tầm thường; (b) rule `SEGMENT` rơi vào nhánh mặc định và đi nguyên xuống trình duyệt; (c) delta qua SSE không được lược; (d) bỏ rule `sensitive` không chỉ làm "kết quả có thể khác" mà **đổi rule nào khớp tiếp theo** — rule chặn `off` cho tài khoản nội bộ bị bỏ thì nhóm đó nhận `on`. LaunchDarkly, Unleash Edge / Frontend API và flagd web provider đều **không gửi rule cho client SDK**, chỉ gửi kết quả đã đánh giá.

**Quyết định:** mọi endpoint SDK yêu cầu **SDK key** gắn với một cặp `(project, environment)`; project và environment **suy ra từ key**, không từ tham số. Hai loại key ứng với **hai chế độ đánh giá**:

| Loại key | Chế độ | Endpoint | Rule rời khỏi server? |
| -------- | ------ | -------- | --------------------- |
| `SERVER` | **Local evaluation**: tải toàn bộ rule của environment, cache in-process, nhận delta qua SSE, đánh giá tại chỗ < 1ms, fail-static khi mất kết nối | `GET /sdk/config`, `GET /sdk/stream` | Có — chỉ backend của developer mới có key này |
| `CLIENT` | **Remote evaluation theo OFREP** (OpenFeature Remote Evaluation Protocol): SDK gửi evaluation context, Service 2 chạy **cùng evaluator** với SERVER và trả về `ResolutionDetails` đã đánh giá cho từng flag; SSE chỉ báo "cấu hình đã đổi, gọi lại" | `POST /ofrep/v1/evaluate/flags` (bulk), `POST /ofrep/v1/evaluate/flags/{key}`, `GET /sdk/stream?mode=notify` | **Không bao giờ** |

Hệ quả: một evaluator, một kết quả cho cả hai loại key (không còn "kết quả phía trình duyệt có thể khác phía server"); bất biến I11 trở thành "payload cho CLIENT key không chứa **bất kỳ** rule nào"; provider web của UDP tương thích với mọi OFREP client có sẵn của OpenFeature; và trình duyệt không cần giữ SSE với header `Authorization` (thứ `EventSource` không làm được). Rate limit của CLIENT key tính theo `(key, IP)` và có cache kết quả theo `(configVersion, hash(context))`. Chi tiết ở §6.2 và §12.

> **[v4.6] Hiện thực OFREP.** Theo openapi của open-feature/protocol: enum `reason` của OFREP ĐÓNG và không có DEFAULT ⇒ lõi phát DEFAULT, dây mang `STATIC` (song ánh — lõi không bao giờ phát STATIC); DISABLED trả KHÔNG `value` (`codeDefaultFlag` — ứng dụng dùng default trong code). Cache kết quả bulk là LRU có trần theo `(environment, configVersion, phiên bản ngữ nghĩa evaluator, hash(context))`; ETag là hàm của CẢ bộ đó — chỉ `configVersion` thì client đổi context mà giữ `If-None-Match` sẽ nhận 304 cho kết quả của người khác (§6.2).

#### ADR-04 — Environment là công dân hạng nhất

**Vấn đề:** cùng một flag key phải có giá trị khác nhau ở `dev` và `prod` — đây là yêu cầu tối thiểu của mọi hệ feature flag dùng được trong thực tế. Thiết kế v2.0 gắn flag thẳng vào Project nên không biểu diễn được điều này, và việc bổ sung sau sẽ kéo theo migration phá vỡ dữ liệu.

**Quyết định:** tách `FeatureFlag` (định nghĩa: key, type, variants — dùng chung toàn project) khỏi `FlagEnvConfig` (trạng thái bật/tắt, default variant, rule — riêng từng environment). SDK key gắn environment, nên SDK chỉ nhìn thấy cấu hình của đúng environment của nó.

#### ADR-05 — Đúng nhờ trạng thái bền vững, nhanh nhờ tín hiệu

**Vấn đề:** ba quyết định trước đó biến `LISTEN/NOTIFY` và `pg_advisory_lock` thành **điều kiện cần cho tính đúng đắn** — mất chúng thì hệ thống sai chứ không phải chậm. Điều này tạo ra một ràng buộc triển khai nghiêm trọng và khó thấy: cả hai tính năng **ngừng hoạt động khi đi qua connection pooler ở chế độ transaction**, vốn là mặc định của hầu hết Postgres managed và serverless (Supabase cổng 6543, endpoint pooled của Neon).

| Cơ chế | Vì sao vỡ sau pooler transaction mode |
| ------ | -------------------------------------- |
| `LISTEN` | Đăng ký gắn với **một backend cụ thể**. Sau mỗi transaction, kết nối trả về pool và đăng ký mất. PgBouncer chặn thẳng lệnh này ở chế độ transaction |
| `pg_advisory_lock` | Khóa gắn với **session**. Kết nối về pool nhưng khóa vẫn giữ; lệnh `unlock` sau đó đi vào backend khác ⇒ khóa kẹt vĩnh viễn, đồng thời backend cũ mang theo khóa sang phục vụ client khác |
| Serverless autosuspend | Kết nối `LISTEN` bản chất là im lặng, bị nhà cung cấp coi là nhàn rỗi và cắt sau vài phút |

**Quyết định:** đảo ngược quan hệ phụ thuộc. Hệ thống **đúng nhờ dữ liệu trong bảng**; `NOTIFY` chỉ là **bộ tăng tốc tùy chọn**. Mất nó thì độ trễ tăng từ vài chục mili-giây lên tối đa một chu kỳ poll (500ms), không sai kết quả. **[v4.1]** Đo trên Supabase: `NOTIFY` tới listener sau ~150–190ms.

> Nguyên tắc: *đúng nhờ trạng thái bền vững, nhanh nhờ tín hiệu tức thời — không bao giờ đúng **nhờ** tín hiệu.*

Ba thay đổi cụ thể, tất cả đều là SQL chuẩn chạy được qua mọi pooler:

**(a) Khóa phân tán → cơ chế lease.** Thay `pg_advisory_lock` bằng giành quyền trên chính hàng dữ liệu:

```sql
UPDATE rollout_sessions
SET claimed_by    = $workerId,
    claimed_until = now() + interval '60 seconds',
    version       = version + 1
WHERE id = (
  SELECT id FROM rollout_sessions
  WHERE status IN ('PENDING','IN_PROGRESS')
    AND (claimed_until IS NULL OR claimed_until < now())
  ORDER BY updated_at ASC
  FOR UPDATE SKIP LOCKED   -- khóa mức hàng, an toàn qua mọi pooler
  LIMIT 1
)
RETURNING *;
```

| So với advisory lock | |
| -------------------- | - |
| Chạy qua pooler | Gỡ bỏ ràng buộc triển khai |
| Worker chết đột ngột | Lease tự hết hạn theo lịch định trước; advisory lock chỉ nhả khi kết nối TCP thật sự đóng, có thể mất vài phút với kết nối treo |
| Quan sát được | `SELECT claimed_by, claimed_until` cho biết ai đang giữ gì; advisory lock gần như vô hình |
| Không giữ kết nối lâu | Transaction chỉ vài mili-giây, dù công việc kéo dài hàng phút |

**(b) Lan truyền thay đổi flag → ba tầng có tự kiểm, con trỏ theo `config_version`.**

```
Tầng 1 — config_version + snapshot     NGUỒN SỰ THẬT. Luôn bật. Không thể sai.
Tầng 2 — delta theo config_version     ĐƯỜNG NHANH. Yêu cầu LIÊN TỤC (n, n+1, n+2…).
Tầng 3 — NOTIFY                        ĐÁNH THỨC vòng poll. Không mang dữ liệu.
```

**Vì sao con trỏ là `config_version`, không phải `BIGSERIAL` và cũng không phải `xid8` (v4 sửa v3.2):**

- `BIGSERIAL` phản ánh thứ tự *bắt đầu* transaction: dòng id nhỏ có thể commit **sau** dòng id lớn, replica đặt con trỏ ở id lớn sẽ bỏ sót vĩnh viễn dòng id nhỏ. Đây là bẫy thật.
- v3.2 giải bằng `xid8` + `pg_snapshot_xmin(pg_current_snapshot())`. Cơ chế đó **đúng về mặt PostgreSQL** nhưng giải một bài toán không tồn tại trong thiết kế này, và còn có lỗi thứ tự: `xid` được cấp lúc transaction ghi dòng đầu tiên, còn `config_version` được cấp lúc lấy row-lock hàng `Environment`. T1 (xid 100) có thể nhận version 48 và T2 (xid 101) nhận version 47; replica `ORDER BY xid` áp 48 rồi 47, và nếu đối chiếu bằng `max(version)` thì "checksum" vẫn khớp trong khi trạng thái sai. `config_version` là **số đếm**, không phải hash nội dung, nên nó không phải checksum.
- **Điểm mấu chốt:** `config_version` được cấp **dưới row-lock của hàng `Environment` và lock được giữ tới commit**. Version n+1 chỉ có thể được cấp *sau khi* transaction mang version n đã commit. Do đó **thứ tự nhìn thấy trùng thứ tự version**, và không tồn tại "hổng vĩnh viễn": một replica đã thấy n+1 chắc chắn thấy được n. Con trỏ theo `config_version` là đủ, đúng, và đơn giản hơn: không cần kiểu `xid8` (Prisma không hỗ trợ), không cần `$queryRaw` (đọc con trỏ; câu `$queryRaw` duy nhất của đường lan truyền là câu nạp snapshot [v4.2], xem §6.3), không cần quy tắc "horizon đứng yên 30 giây", không bị transaction dài của pg-boss hay provisioning chặn đường nhanh.

```sql
-- Mọi transaction đổi cấu hình flag trong một environment, THEO ĐÚNG THỨ TỰ NÀY:
BEGIN;
-- 1. Khóa hàng Environment ĐẦU TIÊN — tuần tự hóa mọi thay đổi của env, chống deadlock,
--    và là nơi cấp config_version.
UPDATE environments SET config_version = config_version + 1
WHERE id = $envId RETURNING config_version;            -- ⇒ v
-- 2. Thay đổi thật (rule, env-config, variant, segment...)
UPDATE flag_targeting_rules ...;
-- 3. Ghi outbox CUỐI CÙNG, mang đúng v
INSERT INTO config_change_log (environment_id, config_version, change_type, payload)
VALUES ($envId, v, 'rule.replaced', $delta);
COMMIT;

-- Replica đọc delta: chỉ lấy phần liên tục ngay sau con trỏ
SELECT * FROM config_change_log
WHERE environment_id = $1 AND config_version > $last
ORDER BY config_version;
-- Áp từng dòng, yêu cầu row.config_version == last + 1; gặp hổng ⇒ dừng, lấy snapshot.
```

> v3.2 có hai quy tắc loại trừ nhau: "UPDATE `config_version` luôn là thao tác **cuối cùng**" và "dòng outbox mang `config_version` **sau** thay đổi". Muốn ghi version vào outbox thì phải biết giá trị sau khi tăng, nên UPDATE phải đứng **trước**. Quy tắc thật là: **khóa hàng `Environment` đầu tiên, ghi outbox cuối cùng.**

**Tầng 1 là bộ kiểm chứng của tầng 2 — theo nghĩa đúng:** replica áp xong một lô delta thì con trỏ của nó bằng version cuối cùng đã áp. Định kỳ (500ms) nó đọc `Environment.config_version` thật:

```
Con trỏ = 47, version thật = 47   ✓ khớp   → dùng cache
Con trỏ = 47, version thật = 49   → còn delta chưa đọc → đọc tiếp tầng 2
Con trỏ = 47, dòng kế tiếp = 49   ✗ hổng   → dòng 48 đã bị dọn hoặc mất → snapshot
Con trỏ = 47, version thật = 45   ✗ lùi    → environment bị restore/reset → snapshot
```

Hệ quả quan trọng: **tầng 2 không thể làm hỏng trạng thái.** Dòng bị dọn, replica offline quá lâu, bug trong logic áp delta — tất cả biểu hiện thành *hổng* hoặc *lệch*, và hệ thống tự sửa ở vòng poll kế tiếp. Ngoài ra, mỗi 60 giây replica tính `sha256(snapshot đã chuẩn hóa)` và so với `Environment.config_hash` (S2 cập nhật trong cùng transaction) — đây mới là **checksum nội dung**, bắt được cả lỗi áp delta sai nội dung nhưng đúng số.

**Quy tắc rơi tầng — không nhánh nào dẫn tới trạng thái sai:**

| Tình huống | Hành động |
| ---------- | --------- |
| Hổng trong chuỗi `config_version` | Lấy snapshot, đặt con trỏ = version của snapshot |
| Version thật lùi | Lấy snapshot |
| `config_hash` lệch sau khi áp delta | Lấy snapshot, tăng `changefeed_hash_mismatch_total`, ghi cảnh báo (đây là bug) |
| Rơi về snapshot 3 lần liên tiếp | **Ngắt mạch**: tắt tầng 2 cho environment đó 5 phút, tăng `changefeed_fallback_total` |
| `NOTIFY` không khả dụng (pooler, autosuspend) | Mất đường đánh thức; poll 500ms vẫn chạy |

> **[v4.8] Hai bộ đếm này lên Prometheus.** Service 2 có `GET /metrics` (registry mặc định, số đo mặc định tiền tố `udp_flag_`): `changefeed_hash_mismatch_total`, `changefeed_fallback_total` (giữ đúng tên, phản chiếu từ bộ đếm đồng bộ của change feed), và ba bộ đếm có định nghĩa cho E4 — `udp_flag_db_queries_total` (MỌI sự kiện truy vấn của client Prisma của S2: `COMMIT` có, `BEGIN` không phát; kênh LISTEN của tầng 3 là kết nối `pg` riêng, KHÔNG đếm), `udp_flag_sse_bytes_total{event=snapshot|flag_changed|heartbeat|retry}` (đếm ở chỗ ghi duy nhất của hub, sau khi khối được ghi) và `udp_flag_sdk_config_bytes_total` (body 200; 304 không có body).

Xấu nhất là chậm hơn và tốn băng thông hơn — không bao giờ sai.

**Ba biện pháp bắt buộc đi kèm:**

| Biện pháp | Vì sao bắt buộc |
| --------- | --------------- |
| **Cache snapshot** theo `(environmentId, keyType)` trong bộ nhớ flag-service, xóa khi version tăng | Không có nó, 500 SDK cùng phát hiện thay đổi trong cửa sổ 500ms sẽ tạo 500 truy vấn; có nó thì đúng **một** truy vấn |
| **Jitter 0–200ms** vào chu kỳ poll | Các instance không đồng pha, tránh đột biến tải |
| **Thứ tự khóa cố định**: `UPDATE environments ... RETURNING config_version` là thao tác **đầu tiên** của mọi transaction đổi flag; outbox ghi **cuối cùng** | Mọi thay đổi flag đều chạm hàng này. Khóa nó đầu tiên biến nó thành điểm tuần tự hóa duy nhất — không thể deadlock giữa hai transaction cùng environment |

**Kênh NOTIFY cần driver riêng:** Prisma không có API nhận notification. Service nào nghe (Service 2 hôm nay, Service 3 khi có) giữ **một kết nối `pg` riêng, session-pinned, bằng CHÍNH role của nó** — với S2 là `DATABASE_URL_S2_DIRECT` (role `udp_s2`, cổng session) — chỉ để `LISTEN`; mất kết nối này thì poll 500ms vẫn chạy. **[v4.1]** Không dùng `DATABASE_URL_DIRECT`: chuỗi đó là owner, đưa vào runtime của một service là bỏ ranh giới quyền của §1.2; đã đo `udp_s2` LISTEN được qua cổng 5432 (nhận sau ~150ms) và không nhận gì qua 6543. Phía phát: `NOTIFY` chạy **TRONG** transaction ghi, ngay sau bước 4 — PostgreSQL chỉ giao notification khi commit, nên transaction rollback không đánh thức ai (đã đo); kênh `flag_changed`, payload `{"environmentId", "configVersion"}`, dựng và đọc bằng một cặp hàm của `@udp/shared-types`.

**Chuyển chế độ để đo đối chứng:** biến môi trường `CHANGEFEED_MODE=snapshot|delta` cho phép bật/tắt tầng 2 mà không sửa code, phục vụ phép đo E4 (§14) — so sánh độ trễ lan truyền, băng thông và tải database giữa hai chế độ trên cùng một hệ thống.

**(c) pg-boss vẫn giữ**, nhưng chạy ở chế độ polling theo điều kiện 1 của ADR-02.

**Nhược điểm phải chấp nhận — ghi lại để trả lời được khi phản biện:**

| # | Nhược điểm | Cách kiểm soát |
| - | ---------- | -------------- |
| 1 | **Mọi thay đổi trong một environment tuần tự hóa qua một hàng** — hai người sửa hai flag khác nhau của cùng env vẫn xếp hàng trên row-lock `Environment` | Transaction chỉ vài round trip — **[v4.2]** phần đọc snapshot dưới khoá là một câu lệnh (§6.3); đây chính là thứ cho ta thứ tự version = thứ tự commit (I15b). Đo ở I20: 50 transaction đồng thời không deadlock, `config_version` tăng đúng 50 |
| 2 | **Lease chuyển gánh nặng đúng đắn sang kỷ luật lập trình** — worker bị GC pause quá lease, worker khác nhận việc, worker cũ tỉnh dậy và cũng ghi | `version` đóng vai trò fencing token; **mọi** đường ghi phải kiểm version trước, **kể cả side effect ra ngoài** (PATCH sang Service 2 mang `If-Match`, promote Argo chỉ sau khi đọc `status.currentStepIndex`). Bất biến I17, I23 |
| 3 | **Polling không bao giờ về 0** — 3 replica × 500ms ≈ 6 truy vấn/giây chạy suốt, kể cả khi hệ thống nhàn rỗi | Truy vấn có index và thường trả về rỗng nên chi phí không đáng kể; nhưng khiến database không bao giờ ngủ. Chu kỳ poll thích ứng (giãn tới 5s khi không có thay đổi) ở §17 |
| 4 | **`ConfigChangeLog` cần được dọn** — replica offline lâu hơn thời gian giữ (7 ngày) sẽ thấy hổng | Hổng ⇒ snapshot. Bất biến I18 |
| 5 | **Độ trễ nền cao hơn** — từ ~150ms (đo trên Supabase) lên tối đa 500ms khi không có `NOTIFY` | Giữ `NOTIFY` làm bộ tăng tốc ở môi trường đo; báo cáo **cả hai** con số ở E4 kèm giải thích |
| 6 | **Thêm cơ chế phải kiểm thử** | Bất biến I15a/I15b/I15c và I16–I21 (§13.3) |
| 7 | **`config_hash` tính trên snapshot chuẩn hóa tốn CPU** ở environment có hàng nghìn flag | Chỉ tính mỗi 60 giây và chỉ khi tầng 2 đang bật; đo ở E9 |
| 8 | **Bão snapshot** — nhiều SDK cùng phát hiện version lệch và cùng lấy snapshot | Cache theo `(environmentId, keyType)` + jitter. Còn lại đột biến ở lần đầu sau khi flag-service restart |
| 9 | **Cần thêm chuỗi kết nối session** (`DATABASE_URL_DIRECT` của owner cho pg-boss và migration; `DATABASE_URL_S2_DIRECT` của `udp_s2` cho `LISTEN`; **[v4.3]** `DATABASE_URL_S3_DIRECT` của `udp_s3` cho `LISTEN rollout_intent`) | Ghi ở §15.3; hệ thống vẫn đúng nếu chỉ có chuỗi qua pooler — đặt `CHANGEFEED_NOTIFY_ENABLED=false` (chỉ mất `NOTIFY` của tầng 3) và `ROLLOUT_INTENT_LISTEN_ENABLED=false` (intent chờ vòng quét 5 giây) |
| 10 | **[v4.1] Commit của mọi transaction có `NOTIFY` xếp hàng qua một khoá toàn cục** — `PreCommit_Notify` (`async.c`) lấy `LockSharedObject(DatabaseRelationId, …, AccessExclusiveLock)` và giữ tới sau commit, để hàng đợi notification đúng thứ tự commit | Chỉ phát `NOTIFY` khi `CHANGEFEED_NOTIFY_ENABLED` bật — cấu hình "không NOTIFY" của E4 vì thế không trả giá này; chi phí đo ở E9 |

**Lợi ích còn lại sau khi trừ đi nhược điểm:** hệ thống triển khai được ở mọi nhà cung cấp, replay được sự kiện sau khi replica restart (điều mà Redis Pub/Sub cũng không có), và cả ba cơ chế đều nằm sau interface — nếu E9 đo ra rằng polling không đủ ở quy mô mục tiêu, việc thay bằng Redis Streams chỉ động vào một file, với số liệu làm căn cứ.

#### ADR-06 — Kết nối control plane với cluster của tenant [NEW v4]

**Vấn đề:** Service 1 (deploy workload, chạy domain adapter), Service 3 (điều khiển traffic, đọc trạng thái Rollout) và `MetricsProvider` (truy vấn Prometheus) đều phải chạm vào một cluster **nằm trong tài khoản cloud và VPC của tenant**. v3 không nói S1/S3 lấy quyền vào cluster bằng cách nào, và không nói làm sao Service 3 ở ngoài cluster gọi được `http://prometheus.udp-proj-dev:9090` vốn chỉ resolve được bên trong. Không giải quyết điểm này thì toàn bộ §7 và §8 không triển khai được thật.

**Quyết định:** hai chế độ, **`direct` là mặc định**, `agent` cho cluster private.

| | `direct` (mặc định) | `agent` (cluster không có API endpoint public) |
| - | ------------------- | ---------------------------------------------- |
| Đường vào cluster | API server có **public endpoint** nhưng giới hạn `authorizedNetworks` / `publicAccessCidrs` / `apiServerAccessProfile` về **địa chỉ egress của UDP**; TLS bằng CA của cluster lưu trong `Project.metadata` | `udp-agent` (Deployment trong `udp-system`) mở **kết nối gRPC ra ngoài** tới Service 1, giữ stream; control plane gửi lệnh qua stream, agent thực thi bằng ServiceAccount nội bộ |
| Xác thực | Không lưu kubeconfig dài hạn. Lúc provision, Cloud Adapter tạo namespace `udp-system` và **ba** ServiceAccount có ClusterRole rời nhau — `udp-workload` (S1), `udp-traffic` (S3), `udp-tooling` (domain adapter) — chi tiết ở §12.2. Ba SA chứ không phải một là điều kiện để **API server** cưỡng chế bất biến I25, thay vì trông vào kỷ luật lập trình. Khi cần, S1 dùng credential cloud (đã giải mã) lấy **token cloud ngắn hạn** (EKS: STS presigned `GetCallerIdentity`; GKE: OAuth access token; AKS: AAD token) rồi gọi **TokenRequest** lấy **bound SA token 1 giờ** cho đúng SA mà bên gọi được phép dùng | Agent xác thực với S1 bằng token cấp lúc cài (xoay vòng), S1 xác minh `(projectId, clusterId)` |
| Service 3 lấy quyền | **Không giải mã credential.** Gọi `POST /internal/clusters/:clusterId/token` của S1 (xác thực nội bộ §12), nhận `{ apiEndpoint, caData, token, expiresAt }` sống 1 giờ, cache và xin lại trước hạn | Gửi lệnh qua S1 |
| Prometheus trong cluster | **API-server service proxy**: `GET /api/v1/namespaces/{ns}/services/http:prometheus-server:9090/proxy/api/v1/query?query=...`. Không cần ingress, không phơi Prometheus ra Internet; RBAC chỉ cho `services/proxy` trên đúng service đó | Agent proxy tới ClusterIP |
| Datadog / SaaS | Gọi thẳng API SaaS bằng key trong `tool_config` (đã mã hóa như §4.3), qua **egress guard** chống SSRF (§12) | như trái |

**Lý do chọn `direct` làm mặc định:** không thêm thành phần chạy trong cluster của khách, không thêm bề mặt tấn công mới, và mọi truy cập đều đi qua RBAC + audit log của chính API server (I25 đối chiếu audit log này). Cái giá là API endpoint phải public (có allowlist) — chấp nhận được với EKS/GKE/AKS mặc định. `agent` được thiết kế đủ để bật cho tenant yêu cầu private cluster; luồng nghiệp vụ không đổi vì cả hai chế độ nằm sau cùng một interface `ClusterAccess` (§3.1).

**Bất biến:** (I24) không có kubeconfig hay SA token nào sống quá 1 giờ được ghi xuống database hay đĩa; (I25) mỗi service chỉ chạm loại đối tượng K8s được phân công ở §1.2.

#### ADR-07 — Engine provisioning: SDK cloud trực tiếp hay Pulumi / Terraform / Crossplane [NEW v4]

**Vấn đề:** provisioning một cluster EKS gồm 12–15 loại tài nguyên có thứ tự (VPC, subnet, route table, IGW, NAT, security group, IAM role cho control plane và node, cluster, OIDC provider, node group, add-on CNI/CoreDNS/kube-proxy/EBS CSI, kubeconfig), mỗi bước phải poll. Pulumi Automation API (TypeScript native) hay Terraform đã có sẵn state, preview, destroy; Crossplane có provider cho cả ba cloud. v3 chọn gọi SDK trực tiếp mà không biện minh.

**Quyết định:** **giữ SDK trực tiếp** cho Cloud Adapter, nhưng cấu trúc mỗi adapter thành một **danh sách `ResourceStep` có thứ tự**, mỗi step khai báo `{ kind, idempotencyKey, lookup(tags), create(), waitReady(), delete() }`; `CloudAdapterRunner` chung chạy các step, ghi `ProvisionedResource` trước mỗi `create()`, và chạy `delete()` theo thứ tự ngược khi compensation. Lý do:

| Lựa chọn | Vì sao không (hoặc chưa) |
| -------- | ------------------------ |
| Pulumi Automation API | Rất phù hợp về ngôn ngữ, nhưng kéo theo state backend riêng (thêm nơi phải bảo mật), binary `pulumi` trong image, và quan trọng nhất: **C3 muốn đo effort viết adapter** — nếu adapter chỉ là 50 dòng gọi Pulumi thì E1 đo Pulumi chứ không đo khung của UDP |
| Terraform / OpenTofu | Cần `terraform` binary, state, HCL sinh động; không type-safe với phần còn lại của TypeScript |
| Crossplane | Cần một cluster quản lý *trước* để chạy Crossplane — đúng cái ta đang cố tạo (chicken-and-egg cho BYOC); Crossplane vẫn là một tool trong domain Infrastructure |

**Hệ quả:** (1) Cloud Adapter là phần tốn công nhất của khóa luận, và §14 E1 báo cáo LOC của từng step; (2) `ResourceStep` là ranh giới để thay engine sau này — một `PulumiCloudAdapter` cài cùng interface `CloudAdapter` là hướng mở ở §17, và nếu E1 cho thấy effort quá lớn thì đó là số liệu để đổi quyết định; (3) sổ tài nguyên phải liệt kê **đủ** các `kind` (§4.2), gồm cả tài nguyên do Kubernetes tạo ra (ELB/ENI của Service `LoadBalancer`, EBS của PVC) mà adapter không tạo trực tiếp nhưng phải dọn.

#### ADR-08 — Trạng thái của adapter sống ở đâu [NEW v4 — nền tảng của C3]

**Vấn đề:** ADR-07 chọn gọi SDK cloud trực tiếp và cấu trúc thành `ResourceStep`. Nhưng câu hỏi khó hơn chưa được trả lời: **sau khi tiến trình chết giữa chừng, ta biết đã tạo được những gì bằng cách nào?** Mọi công cụ IaC đều trả lời bằng một hiện vật do chính nó sở hữu và duy trì:

| Công cụ | Nơi giữ trạng thái | Hỏng thế nào |
| ------- | ------------------ | ------------- |
| Terraform / OpenTofu | **State file** trên S3 hoặc backend, có lock riêng | Tranh chấp lock; crash giữa `apply` và lúc ghi state để lại **state drift** phải `import` bằng tay; state chứa secret nên là một kho bí mật nữa phải bảo vệ |
| Pulumi | State backend (dịch vụ Pulumi hoặc self-hosted) | Như trên, cộng phụ thuộc một dịch vụ ngoài |
| Crossplane | CR trong **etcd** của cluster quản lý | Cần một cluster có sẵn *trước* — chicken-and-egg với BYOC (ADR-07) |
| Helm | Release state trong **Secret** của namespace | Ai đó `kubectl edit` tài nguyên thì Helm không biết cho tới lần `diff` kế tiếp |

Cả bốn đều giả định **ta sở hữu state**. Giả định đó vỡ ở đúng bối cảnh của UDP, theo bốn cách:

1. **Provision vào tài khoản của người khác.** Khách có toàn quyền và có thể xóa hoặc sửa tài nguyên ngoài luồng. State của ta lập tức nói dối.
2. **Không giữ được lock xuyên suốt.** Một lần provision mất 10 tới 20 phút. Giữ lock cả quãng đó qua một tiến trình có thể bị OOM-kill là một lời hứa không giữ được.
3. **Một state file cho mỗi tenant.** Với N project là N hiện vật phải mã hóa, sao lưu, xoay khóa và dọn. Đây là bề mặt tấn công và bề mặt vận hành mà mô hình BYOC không đáng phải trả.
4. **Một phần tài nguyên do Kubernetes sinh ra.** `Service` kiểu `LoadBalancer` tạo ELB và ENI; `PersistentVolumeClaim` tạo EBS. **Không state file nào biết chúng tồn tại**, nhưng chúng giữ tham chiếu tới VPC và làm `DeleteVpc` thất bại vĩnh viễn — tài nguyên tiếp tục tính tiền trong tài khoản của khách.

**Quyết định: đảo nguồn sự thật. Sự thật nằm ở nơi nó vốn đã ở đó.**

| Trục | Nguồn sự thật | Vai trò của sổ sách UDP |
| ---- | ------------- | ----------------------- |
| **Cloud Adapter** | **Tag `udp.*` trên chính tài nguyên** trong tài khoản cloud. `lookup(tags + idempotency_key)` chạy **trước mọi** `create()` | `ProvisionedResource` là *gợi ý về thứ tự* để chạy compensation ngược, và là nơi ghi ý định trước khi hành động. Nó **không** được tin khi lệch với cloud |
| **Domain Adapter** | **Trạng thái thật trên cluster**: Helm release, spec của CR, kết quả `healthcheck()`. `detectDrift()` đối chiếu với nó | `DomainConfig.adapter_version` và `CapabilityBinding` là *cache có thể dựng lại*, không phải nguồn sự thật |

**Ba quy tắc làm cho việc đảo này đúng chứ không chỉ là khẩu hiệu:**

| # | Quy tắc | Chặn được điểm crash nào |
| - | ------- | ------------------------- |
| 1 | **Ghi sổ trước lời gọi** với `status = CREATING`, cập nhật `provider_id` sau khi API trả về | Crash **giữa** lời gọi và lúc ghi sổ. Không có quy tắc này thì API cloud thành công nhưng ta không có bằng chứng nào là mình đã gọi |
| 2 | **`lookup()` bắt buộc trước `create()`**, tra theo tag chứ không theo sổ | Crash **sau** khi tài nguyên đã tạo nhưng trước khi ghi `provider_id`. Cũng là cách duy nhất an toàn với API **không có** idempotency token (`CreateVpc` và `CreateSubnet` không có; EKS `clientRequestToken` thì có) |
| 3 | **Compensation đọc sổ, chạy `delete()` ngược, và đánh `ORPHAN_SUSPECTED` cho thứ không xóa được** | Crash trong lúc dọn. Nuốt lỗi ở đây nghĩa là tiền tiếp tục chảy mà không ai biết |

#### Trả lời phản biện sắc nhất: "sổ của bạn khác state file chỗ nào?"

Đây là câu hỏi phải chuẩn bị sẵn, vì nhìn bề ngoài `ProvisionedResource` **giống hệt** một state file: cũng ghi, cũng đọc, cũng dùng để compensation. Tranh luận về nghĩa của chữ "state" thì không thắng được. Câu trả lời là **một mệnh đề bác bỏ được**:

> **Xóa sạch bảng `ProvisionedResource` giữa lúc đang provisioning, hệ thống vẫn hội tụ đúng. Xóa state file của Terraform, nó mù.**

Mệnh đề đó đúng **theo cấu trúc**, không nhờ may mắn, vì tag `udp.key` chứa sẵn khóa của hàng trong sổ:

| Cột trong sổ | Khôi phục từ đâu khi mất sạch sổ |
| ------------ | -------------------------------- |
| `project_id`, `step`, `kind`, `idempotency_key` | Tag `udp.key` = `{projectId}:{step}:{kind}:{name}` |
| `provider_id` | Chính id của tài nguyên quét được |
| `region` | Nơi quét ra nó |
| `status` | Tồn tại trên cloud nghĩa là `CREATED` trở lên |
| **Thứ tự compensation** | **Không nằm trong sổ.** Nó đến từ `networkSteps()` và `clusterSteps()` khai trong code adapter |
| `job_id` | **Không khôi phục được** — và đây là phần trung thực phải nói: đó là dữ liệu lịch sử "job nào đã tạo tài nguyên nào", không tham gia vào tính đúng đắn |

**Ba điểm để nói gọn khi bảo vệ:**

1. **Sổ là cache dựng lại được, state file là nguồn sự thật không dựng lại được.** Terraform state giữ ánh xạ giữa cấu hình và thực tại cùng đồ thị phụ thuộc; cả hai chỉ tồn tại trong file đó. Sổ của UDP không giữ gì mà cloud không giữ.
2. **Mệnh đề này là một hàm chạy được, không phải một lập luận:** `rebuildLedgerFromCloud()` ở §4.2. Nếu nó sai thì C3 sai, và điều đó kiểm được.
3. **Và là một ô trong bảng kết quả:** điểm crash **K10** ở §4.5, đo đối chứng trực tiếp với Terraform và Pulumi ở **E15**. Phản biện được chuyển từ tranh luận sang số liệu.

> **Thứ duy nhất sổ giữ mà cloud không giữ** là *ý định chưa thực thi*: hàng ở `CREATING` mà lời gọi cloud chưa bao giờ xảy ra. Mất nó **an toàn** — `lookup()` không tìm thấy gì nên bước đó chạy lại từ đầu. Đây là lý do quy tắc "ghi sổ trước lời gọi" không biến sổ thành nguồn sự thật: nó chỉ thu hẹp cửa sổ mù, không tạo ra dữ liệu không thể thay thế.

**Hệ quả đối với thiết kế:** hợp đồng adapter không được định nghĩa bằng *loại tài nguyên* mà bằng **máy trạng thái có hành vi khôi phục xác định tại từng cạnh** (§4.2). Đây là điều làm nên đóng góp **C3**, và nó được chứng minh bằng cách **giết tiến trình ở từng điểm** rồi đối chứng với Terraform và Pulumi trên cùng một lưới (**E15**), cùng với ma trận drift đối chứng Helm và Argo CD cho trục Domain Adapter (**E16**).

**Nhược điểm phải chấp nhận — ghi lại để trả lời được khi phản biện:**

| # | Nhược điểm | Cách kiểm soát |
| - | ---------- | -------------- |
| 1 | **`lookup()` tốn thêm một lời gọi API cho mỗi step**, kể cả ở lần chạy đầu khi chắc chắn chưa có gì | Chi phí vài trăm mili-giây trên một thao tác 10 tới 20 phút. Đo ở E2 và báo cáo tách riêng |
| 2 | **Phụ thuộc vào tag còn nguyên vẹn.** Khách xóa tag thì `lookup()` không tìm thấy và adapter sẽ tạo trùng | Tag `udp.key` được ghi trong cùng lời gọi tạo tài nguyên, không phải bằng một lời gọi `TagResource` riêng sau đó. Với API không cho gắn tag lúc tạo, adapter phải dùng cơ chế khác (đặt tên tất định) — liệt kê ở §4.2. Rủi ro còn lại ghi ở §16 |
| 3 | **Không có "kế hoạch" xem trước như `terraform plan`** | `estimateCost()` và thứ tự `ResourceStep` được hiển thị ở bước Preview (§10.5); đây là một dạng plan thu gọn, không phải diff đầy đủ. Ghi ở §16 |
| 4 | **Ta tự viết phần mà Terraform đã làm tốt** | Đúng, và đó là lý do ADR-07 yêu cầu `ResourceStep` là ranh giới thay engine. Nếu E15 cho thấy Terraform thắng trên đa số ô của ma trận crash thì đó là **số liệu để đổi quyết định**, và việc công bố nó là một phần của đóng góp |

### 1.5 Tech Stack

| Lớp                       | Công nghệ                                   | Lý do                                                |
| ------------------------- | ------------------------------------------- | ---------------------------------------------------- |
| **Frontend**              | React 18 + TypeScript                       | Cùng ngôn ngữ với BE, chia sẻ type definition        |
| **Router**                | TanStack Router                             | Type-safe 100%, file-based routing, beforeLoad guard |
| **Server State**          | TanStack Query v5                           | Polling tự dừng, cache, staleTime tuning             |
| **Client State**          | Zustand                                     | Lightweight singleton store, không cần Provider      |
| **UI**                    | shadcn/ui + Tailwind CSS                    | No vendor lock-in, full control, design system       |
| **Form**                  | React Hook Form + Zod                       | Share validation schema với BE                       |
| **HTTP**                  | Axios                                       | Interceptor refresh token + CSRF token               |
| **Backend**               | Node.js + TypeScript + Express              | SDK đầy đủ AWS/GCP/Azure, OpenFeature SDK            |
| **Database**              | PostgreSQL                                  | Quan hệ rõ ràng, JSONB cho phần linh hoạt            |
| **ORM**                   | Prisma ≥ 7 + `@prisma/adapter-pg`           | Type-safe; driver adapter cho phép pg-boss `send()` chạy trong cùng transaction (ADR-02) |
| **Driver phụ**            | `pg` (node-postgres)                        | Một kết nối `pg` session-pinned bằng role của chính service (`DATABASE_URL_S2_DIRECT`, **[v4.3]** `DATABASE_URL_S3_DIRECT`) chỉ để `LISTEN` (ADR-05); Prisma không nhận được notification. Máy trạng thái của kênh là `createListenAccelerator` của `@udp/db`, dùng chung cho hai service |
| **Validate**              | Zod                                         | Schema validation cho JSONB ở tầng application       |
| **Container**             | Docker                                      | Multi-stage build                                    |
| **Orchestration**         | Kubernetes EKS/GKE/AKS                      |                                                      |
| **Service Mesh**          | Istio hoặc Linkerd                          | Traffic routing cho Progressive Delivery             |
| **Progressive Delivery**  | Flagger + Argo Rollouts                     |                                                      |
| **Observability**         | Prometheus + Grafana + Loki + OpenTelemetry |                                                      |
| **Feature Flag Standard** | OpenFeature CNCF + **OFREP**                | Tránh vendor lock-in — tuân thủ `ResolutionDetails`, provider events; CLIENT key dùng OFREP remote evaluation (ADR-03) |
| **Telemetry hook**        | `@openfeature/open-telemetry-hooks` + request store `AsyncLocalStorage` | Span/counter theo semconv có sẵn; phần riêng của UDP là gắn nhãn variant vào metric HTTP (§6.6) |
| **Job Queue**             | pg-boss ≥ 12 (trên PostgreSQL sẵn có)       | Job bền vững qua restart, retry, heartbeat cho job dài, không thêm hạ tầng (ADR-02) |
| **Lan truyền cấu hình**   | Outbox `ConfigChangeLog` + con trỏ `config_version` liên tục + polling 500ms | Đúng nhờ bảng, thứ tự version = thứ tự commit, replay được, chạy qua mọi pooler (ADR-05) |
| **Tăng tốc (tùy chọn)**   | PostgreSQL `LISTEN`/`NOTIFY`                | Đánh thức vòng poll sớm; **không bắt buộc cho tính đúng** |
| **Điều phối worker**      | Lease + `FOR UPDATE SKIP LOCKED`            | Thay `pg_advisory_lock` — quan sát được, tự hết hạn (ADR-05) |
| **Mã hóa credential**     | AES-256-GCM có AAD + envelope encryption (KMS/env) | Per-project DEK, hỗ trợ KEK và DEK rotation; AAD chống hoán đổi ciphertext giữa hai bản ghi |
| **Consistent hashing**    | MurmurHash3, 100 000 bucket                 | Hàm hash như Unleash/flagd; độ phân giải bucket như LaunchDarkly (Unleash chỉ có 100 bucket, không hỗ trợ dưới 1%) |
| **Kết nối cluster tenant** | Bound ServiceAccount token 1h + API-server service proxy | Không lưu kubeconfig dài hạn; Prometheus trong cluster truy vấn được mà không phơi ra Internet (ADR-06) |
| **Credential BYOC**       | AWS AssumeRole + ExternalId, GCP Workload Identity Federation, Azure federated credential; khóa tĩnh là phương án dự phòng | Khách thu hồi bằng cách xóa trust policy, không cần xoay key (§4.3) |
| **Cluster cục bộ (dev)**  | kind / k3d                                  | Phát triển và test không tốn chi phí cloud           |
| **Mock cloud (test)**     | Moto — emulator AWS độc lập (AWS), emulator GCP/Azure        | Test Cloud Adapter trong CI không cần tài khoản thật |
| **Benchmark**             | k6 / autocannon                             | Đo latency và throughput cho §14                     |

---

## 2. Database Design

### 2.1 Sơ đồ quan hệ tổng quan

```mermaid
erDiagram
    User ||--o{ Project : "owns"
    User ||--o{ ProjectMember : "member of"
    Project ||--o{ ProjectMember : "has members"
    Team ||--o{ TeamMember : "has members"
    User ||--o{ TeamMember : "member of"
    Team ||--o{ ProjectTeamGrant : "granted to projects"
    Project ||--o{ ProjectTeamGrant : "grants a role to teams"
    Project ||--o{ Invitation : "invites by link"
    Team ||--o{ Invitation : "invites by link"
    User ||--o{ Invitation : "invited by"
    User ||--o{ PasswordResetToken : "resets"
    User ||--o{ UserIdentity : "signs in with"
    Project ||--o{ Environment : "has"
    Project ||--o{ CloudCredential : "has"
    Project ||--o{ DomainConfig : "has"
    Project ||--o{ FeatureFlag : "has"
    Project ||--o{ DeploymentEvent : "has — no cascade"
    Project ||--o{ RolloutSession : "has"
    Project ||--o{ ProvisioningJob : "has"
    Project ||--o{ AuditLog : "has — no cascade"
    Environment ||--o{ SdkKey : "has"
    Environment ||--o{ FlagEnvConfig : "has"
    Environment ||--o{ ConfigChangeLog : "outbox — change feed"
    Environment ||--o{ RolloutSession : "scoped to"
    FeatureFlag ||--o{ FlagVariant : "has"
    FeatureFlag ||--o{ FlagEnvConfig : "per environment"
    FlagEnvConfig ||--o{ FlagTargetingRule : "has"
    FlagTargetingRule }o--|| FlagVariant : "returns variant"
    FeatureFlag ||--o{ FlagEvaluationStat : "usage telemetry"
    FeatureFlag ||--o{ FlagEvaluationStatDaily : "daily rollup of usage telemetry"
    RolloutSession ||--o{ RolloutEvent : "has"
    RolloutSession }o--o| FlagEnvConfig : "flag-level rollout target"
    RolloutSession }o--o| FlagTargetingRule : "rule whose distribution is ramped"
    Project ||--o{ Segment : "has"
    FlagTargetingRule }o--o| Segment : "SEGMENT rule references"
    ProvisioningJob ||--o{ ProvisionedResource : "resource ledger — written BEFORE cloud call"
    DomainCatalog ||--o{ DomainConfig : "reference table synced by owner from the platform manifest (migrate job, seed)"
    DomainConfig ||--o{ CapabilityBinding : "what this adapter provides at runtime"
    Project ||--o{ CapabilityPreference : "chosen provider when ambiguous"
    Environment ||--o{ DeploymentEvent : "DORA is per environment"

    User {
        uuid id PK
        string email "UNIQUE NOT NULL"
        string password_hash "bcrypt, v4.12 nullable - tai khoan GitHub chua dat mat khau"
        string name "NOT NULL"
        string platform_role "USER or PLATFORM_ADMIN"
        timestamp created_at
        string terms_version "v4.12 nullable - phien ban Dieu khoan da dong y"
        timestamp terms_accepted_at "v4.12 nullable"
    }

    ProjectMember {
        uuid id PK
        uuid project_id FK
        uuid user_id FK
        string project_role "OWNER MAINTAINER DEVELOPER VIEWER"
        timestamp created_at
    }

    Team {
        uuid id PK
        string name "varchar 80, not blank"
        timestamp created_at
    }

    TeamMember {
        uuid id PK
        uuid team_id FK
        uuid user_id FK
        string team_role "OWNER MEMBER"
        timestamp created_at
    }

    ProjectTeamGrant {
        uuid id PK
        uuid project_id FK
        uuid team_id FK
        string project_role "MAINTAINER DEVELOPER VIEWER, never OWNER"
        timestamp created_at
    }

    Invitation {
        uuid id PK
        uuid project_id FK "exactly one of project_id and team_id"
        uuid team_id FK
        string email "lowercase"
        string project_role "project target only, never OWNER"
        string team_role "team target only"
        string token_hash "sha256 hex UNIQUE, the token itself is never stored"
        uuid invited_by FK
        timestamp expires_at
        timestamp accepted_at
        timestamp revoked_at
        timestamp created_at
    }

    Environment {
        uuid id PK
        uuid project_id FK
        string name "dev staging prod — unique per project"
        string k8s_namespace
        boolean is_production "gates dangerous actions"
        int rank "order for promotion"
        int config_version "READ CURSOR and ETag — ADR-05, written only by S2"
        string config_hash "varchar 64 — sha256 of normalized snapshot, content checksum"
        boolean auto_deploy "NEW v4 — CI/CD co duoc tu deploy vao env nay khong"
        timestamp created_at
    }

    RefreshSession {
        uuid id PK
        uuid user_id FK
        uuid family_id "moi lan xoay vong giu nguyen family"
        string token_hash "sha256 hex, UNIQUE"
        timestamp expires_at
        timestamp revoked_at "nullable"
        uuid replaced_by_id FK "nullable - phien da thay the phien nay"
        string user_agent "nullable"
        string ip_address "nullable"
        timestamp created_at
    }

    PasswordResetToken {
        uuid id PK
        uuid user_id FK
        string token_hash "sha256 hex, UNIQUE"
        timestamp expires_at
        timestamp used_at "nullable - dung mot lan"
        timestamp created_at
    }

    UserIdentity {
        uuid id PK
        uuid user_id FK
        enum provider "GITHUB"
        string provider_user_id "id bat bien cua nha cung cap"
        timestamp created_at
    }

    IdempotencyKey {
        uuid id PK
        uuid project_id FK
        uuid user_id FK
        string endpoint "phuong thuc + duong dan, vi du POST /projects/:id/members"
        string idempotency_key "UUID do client sinh"
        string body_hash "sha256 hex cua body da chuan hoa"
        int response_status
        jsonb response_body "response cu, phat lai nguyen van"
        timestamp expires_at "song 24 gio"
        timestamp created_at
    }

    WebhookTokenUse {
        uuid id PK
        uuid project_id FK
        string issuer "suy tu cau hinh project, khong bao gio tu iss cua token"
        string token_id "jti, hay oidc.circleci.com/job-id voi CircleCI"
        string pipeline_id
        uuid environment_id
        string body_digest "chuoi HMAC hex da kiem - phan biet retry voi replay"
        uuid deployment_id "null khi loi ra khong tao lan deploy nao"
        timestamp used_at "dong ho DATABASE, thay vai created_at"
        timestamp expires_at "exp cua chinh token, khong phai mot DEFAULT"
    }

    SdkKey {
        uuid id PK
        uuid environment_id FK
        string key_type "SERVER or CLIENT"
        string key_hash "sha256 — plaintext shown once"
        string key_suffix "6 ky tu CUOI, de phan biet khoa tren UI"
        timestamp last_used_at
        timestamp revoked_at "nullable"
        string label "nullable"
        uuid created_by FK
        timestamp created_at
    }

    Project {
        uuid id PK
        uuid owner_id FK
        string name "NOT NULL"
        string repo_url "nullable"
        enum creation_mode "CREATE_NEW or IMPORT_EXISTING"
        string language_runtime "nodejs python java"
        enum status "DRAFT PROVISIONING ACTIVE ERROR DELETED"
        jsonb metadata "NEW — clusterId apiEndpoint region"
        jsonb resource_quota "NEW v4 — tran tai nguyen, moi adapter call phai kiem"
        enum expiry_action "NEW v4 — WARN TEARDOWN"
        jsonb cluster_access "NEW v4 — ADR-06, cach ket noi cluster"
        int domain_set_version "NEW v4 — optimistic lock cho ca tap domain"
        jsonb repo_scan "v4.11 — ket qua quet repo moi nhat, nullable"
        jsonb build_settings "v4.12 — cai dat build, nullable"
        timestamp created_at
        timestamp updated_at
        timestamp expires_at "nullable"
    }

    CloudCredential {
        uuid id PK
        uuid project_id FK
        enum provider "AWS GCP AZURE"
        enum mode "BYOC MANAGED"
        string region "v4.11"
        text encrypted_payload "app-level encryption"
        boolean is_active "partial unique index"
        timestamp created_at
        text encrypted_dek
        int kek_version
        int dek_version
        string auth_kind
        string nonce
        string auth_tag
        string fingerprint
        timestamp last_validated_at "nullable"
        uuid created_by FK
    }

    DomainCatalog {
        string domain_type PK "CICD MONITORING INGRESS ... — rows synced from registry, never hand-edited"
        enum tier "CORE STANDARD ADVANCED"
        string display_name
        int default_order "tie-break within a topological tier"
        boolean is_available "false hides a domain without deleting history"
    }

    DomainConfig {
        uuid id PK
        uuid project_id FK
        string domain_type FK "FK to DomainCatalog — NOT an enum, see 5.3 — unique per project"
        boolean is_enabled
        enum domain_status "PENDING DEPLOYING ACTIVE RECONFIGURING SWITCHING TEARINGDOWN BLOCKED ERROR"
        string selected_tool "github-actions prometheus-grafana"
        jsonb tool_config "Zod validated per domain+tool"
        timestamp updated_at
        string adapter_version "nullable"
        jsonb last_error "nullable"
        jsonb webhook_secret "nullable, v4.11 chỉ hàng CICD, niêm phong"
        boolean oidc_required "v4.12 chỉ hàng CICD, Trusted Deploy đã bắt buộc chưa"
    }

    FeatureFlag {
        uuid id PK
        uuid project_id FK
        string key "unique per project"
        text description "nullable"
        enum flag_type "BOOLEAN STRING NUMBER JSON"
        uuid default_variant_id "FK → FlagVariant, fallback"
        enum lifecycle_status "DRAFT ACTIVE ARCHIVED"
        string stickiness_attribute "default targetingKey — chuan OpenFeature"
        timestamp created_at
        timestamp updated_at "optimistic lock"
        boolean permanent
        timestamptz activated_at "[v4.9] nullable; lan chuyen sang ACTIVE gan nhat, trigger dat"
    }

    FlagVariant {
        uuid id PK
        uuid flag_id FK
        string key "on off treatment-a — unique per flag"
        jsonb value "must match flag_type"
    }

    FlagEnvConfig {
        uuid id PK
        uuid flag_id FK
        uuid environment_id FK
        boolean is_enabled "off means SDK returns code default"
        uuid default_variant_id "FK → FlagVariant, override theo env"
        timestamp updated_at "optimistic lock scope"
        boolean is_tracked "v4.3 — flag đang gắn nhãn ff ở env này"
    }

    FlagTargetingRule {
        uuid id PK
        uuid flag_env_config_id FK "NEW — rules are per environment"
        enum rule_type "ALL USER_BASED ATTRIBUTE_BASED SEGMENT — WHO matches"
        jsonb condition "Zod validated per rule_type"
        jsonb serve "WHAT to serve: one variant_id OR weighted distribution"
        string bucket_salt "stable salt for distribution"
        int priority "lower = higher priority"
        string description "nullable"
    }

    Segment {
        uuid id PK
        uuid project_id FK
        string name "unique per project"
        jsonb conditions "{ all: conditions AND, userIds } [v4.6]"
        timestamp updated_at
        string description "nullable"
        timestamp created_at
    }

    CapabilityBinding {
        uuid id PK
        uuid domain_config_id FK
        uuid environment_id FK "nullable — cluster-scoped binding"
        string capability_id "metrics.query mesh.traffic-split ..."
        string provided_by "monitoring:prometheus-grafana"
        string endpoint "nullable"
        jsonb attributes "encrypted when marked secret"
        string schema_version "capability contract version"
        timestamp updated_at
    }

    CapabilityPreference {
        uuid id PK
        uuid project_id FK
        string capability_id
        string provider_tool_id "user choice when AMBIGUOUS_PROVIDER"
    }

    FlagEvaluationStat {
        uuid id PK
        uuid flag_id FK
        uuid environment_id FK
        string variant_key
        bigint eval_count "rolled up hourly from SDK reports"
        timestamp bucket_hour
    }

    FlagEvaluationStatDaily {
        uuid id PK
        uuid flag_id FK
        uuid environment_id FK
        string variant_key
        bigint eval_count "daily rollup of FlagEvaluationStat"
        timestamp bucket_day "UTC day start"
        timestamp last_bucket_hour "latest positive-count hour of the day, nullable"
    }

    ConfigChangeLog {
        bigint id PK "display only"
        uuid environment_id FK
        int config_version "READ CURSOR — contiguous per environment, unique (env, version)"
        string change_type
        jsonb payload "full delta — no 8KB limit"
        uuid actor_user_id "nullable — who changed, for time travel"
        timestamp created_at "for pruning"
    }

    RolloutSession {
        uuid id PK "used as rolloutId in URL"
        uuid project_id FK
        uuid environment_id FK "NEW — rollout is per environment"
        uuid flag_env_config_id FK "nullable — required for FLAG_LEVEL"
        uuid targeting_rule_id FK "nullable — rule whose distribution is ramped"
        uuid target_variant_id FK "nullable — variant being rolled out"
        numeric baseline_percentage "percentage before rollout — rollback target"
        enum rollout_scope "FLAG_LEVEL SERVICE_LEVEL"
        enum strategy "CANARY ATTRIBUTE_SPLIT BLUE_GREEN"
        string control_mode "udp-driven or tool-driven — NEW"
        string workload_name "k8s Deployment or Rollout name — NEW"
        enum status "PENDING IN_PROGRESS PAUSED DONE FAILED"
        numeric current_traffic_percentage "updated on each promote"
        string version_new "Docker image tag — nullable for FLAG_LEVEL"
        string version_old "Docker image tag for rollback"
        jsonb traffic_match "v4.11 — ATTRIBUTE_SPLIT service-level: header, value; nullable"
        jsonb thresholds "errorRate latencyP99Ms relativeErrorRate minErrors maxConsecutiveBreaches"
        jsonb metric_queries "NEW — override default queries"
        numeric step_percent "percent increase per promote"
        int step_interval_seconds "min dwell time per step BEFORE promote"
        int analysis_interval_seconds "default 30 — metrics checked every tick"
        int warm_up_requests "default 100"
        timestamp last_step_at "when traffic last changed"
        jsonb last_decision "PROMOTE HOLD ROLLBACK + reason — not an event per tick"
        int version "NEW — optimistic lock and fencing token"
        string claimed_by "NEW — worker holding the lease"
        timestamp claimed_until "NEW — lease expiry, replaces advisory lock"
        enum fail_reason "AUTO_ROLLBACK MANUAL EXPIRED DEPENDENCY_DOWN — nullable"
        timestamp created_at
        timestamp updated_at
        int metric_window_seconds
        int max_duration_seconds
        uuid created_by FK
    }

    ProvisioningJob {
        uuid id PK
        uuid project_id FK
        enum job_type "PROVISION TEARDOWN DOMAIN_APPLY ENVIRONMENT_APPLY"
        enum state "QUEUED NETWORK CLUSTER CLUSTER_ACCESS DOMAINS DONE CANCEL_REQUESTED COMPENSATING COMPENSATION_FAILED FAILED"
        int version "fencing token — every UPDATE checks it"
        string claimed_by "worker holding the lease"
        timestamp claimed_until "lease expiry"
        jsonb last_error "nullable"
        int attempt "retry counter — display only"
        timestamp heartbeat_at "display only — pg-boss heartbeat is authoritative"
        timestamp created_at
        timestamp updated_at
        jsonb payload
        jsonb estimated_cost "nullable"
    }

    AuditLog {
        uuid id PK
        uuid project_id FK "NO CASCADE — kept forever"
        uuid actor_user_id FK "nullable for system actions"
        string actor_type "USER SYSTEM SDK"
        string action "flag.activate domain.switch credential.update"
        string target_type
        string target_id
        jsonb before "redacted"
        jsonb after "redacted"
        string ip_address
        timestamp occurred_at
        uuid environment_id FK "nullable"
        string user_agent "nullable"
    }

    RolloutEvent {
        uuid id PK
        uuid session_id FK "NEW — replaces project_id + flag_id"
        enum action "PROMOTE ROLLBACK PAUSE RESUME COMPLETE EXPIRE DEPENDENCY_DOWN — khong co HOLD"
        boolean is_intent "NEW v4 — true la S1 ghi (y dinh nguoi dung), false la S3 ghi (da thuc thi)"
        numeric traffic_percentage
        jsonb metric_snapshot "errorRate latencyP99Ms requestCount query windowSec"
        string reason "NEW — vi sao, vd errorRate 0.08 > threshold 0.05"
        jsonb reason_detail "v4.12 — ly do dang ma + so cho giao dien hai ngon ngu"
        enum triggered_by "MANUAL AUTO"
        uuid actor_user_id FK "nullable — NULL khi la quyet dinh tu dong"
        uuid caused_by_event_id FK "nullable — intent da sinh ra event thuc thi nay"
        timestamp created_at
        timestamp processed_at "nullable"
    }

    DeploymentEvent {
        uuid id PK
        uuid project_id FK "NO CASCADE — kept forever"
        uuid environment_id FK "DORA counts production only"
        uuid deployment_id "groups START SUCCESS FAILURE of one deploy"
        enum event_type "DEPLOY_START DEPLOY_SUCCESS DEPLOY_FAILURE ROLLBACK FLAG_CHANGE"
        string pipeline_id "unique with project and event_type"
        string workload_name
        string image_tag "nullable"
        string commit_sha "nullable"
        timestamp commit_timestamp "for lead time for changes"
        uuid restores_deployment_id "nullable — links rollback to failed deploy"
        uuid rollout_session_id "nullable — links to auto-rollback of C1"
        enum triggered_by "WEBHOOK MANUAL ROLLBACK AUTO"
        jsonb metadata "nullable"
        timestamp occurred_at "for DORA metrics"
    }

    ProvisionedResource {
        uuid id PK
        uuid job_id FK
        uuid project_id FK
        string step "NETWORK CLUSTER DOMAINS K8S_MANAGED"
        string kind "vpc subnet nat-gateway cluster nodegroup k8s-loadbalancer ..."
        string idempotency_key "UNIQUE — written BEFORE the cloud call"
        string provider_id "nullable until the API returns"
        string region
        enum status "CREATING CREATED READY DELETING DELETED ORPHAN_SUSPECTED"
        timestamp created_at
        timestamp updated_at
        enum provider
    }
```

### 2.2 Chi tiết từng bảng

> **Ai điền các cột thời gian [v4.x — Plan #61 61d-1].** Các bảng dưới đây ghi `DEFAULT NOW()`, và đó LÀ default của
> database — nhưng mọi đường ghi đi qua Prisma `@default(now())` **sinh giá trị ở MÁY của writer**, không ở database:
> đo 02/10/2026 (một transaction rồi rollback), giá trị lưu lệch 13 ms so với `Date.now()` của tiến trình và 1 567 ms
> so với `now()` của database. Nghĩa là 22 dòng `DEFAULT NOW()` còn lại trong mục này mô tả ĐÚNG schema nhưng KHÔNG
> mô tả nguồn đồng hồ thật; `id` dạng `uuid(7)` cũng vậy. Chỉ `deployment_events.occurred_at` dùng
> `clock_timestamp()` nên thật sự do database cấp.
>
> **Luật từ đây:** cột nào có **một quyết định đọc thứ tự của nó**, hoặc có **nhiều hơn một tiến trình ghi** đồng
> thời với một quyết định như vậy, phải khai `@default(dbgenerated("clock_timestamp()"))` — nhiều tiến trình chỉ có
> một đồng hồ chung là đồng hồ database (xem ghi chú về lease ở cuối §9). Cột chỉ để hiển thị, phân trang hay dọn dẹp
> thì đồng hồ của writer là đủ. Ba chỗ còn dùng đồng hồ writer mà CÓ liên quan tới thứ tự, kèm điều kiện để chúng còn
> an toàn:
>
> 1. `audit_logs.occurred_at` — **nhiều tiến trình ghi** (Service 1 và Service 2; mục này cho phép cả Service 3, xem
>    ghi chú "Nhiều writer" của bảng `AuditLog`). An toàn vì **không quyết định nghiệp vụ nào** đọc thứ tự của nhật
>    ký: nó chỉ hiển thị, và phân trang OFFSET không lặp/sót nhờ khoá sắp hai cột `(occurred_at, id)` bất biến. Hậu
>    quả tối đa: một dòng do Service 2 ghi lệch chỗ trong danh sách, tối đa bằng độ lệch đồng hồ.
> 2. `rollout_sessions.created_at` và `rollout_events.created_at` — **CÓ quyết định đọc thứ tự**: Service 3 xếp hàng
>    đợi vòng quét theo `rollout_sessions.created_at ASC`, và chọn intent theo `rollout_events.created_at ASC` ("người
>    dùng bấm trước thì được làm trước", §7.6). An toàn vì cả hai tập hàng được xếp đều do **một tiến trình duy nhất**
>    ghi (Service 1; worker nằm trong chính tiến trình API, §8.5 Plan #28 QĐ-2). **Điều kiện:** thêm thực thể
>    core-backend thứ hai thì phải đổi hai cột này sang `clock_timestamp()` TRƯỚC, nếu không hai replica lệch đồng hồ
>    sẽ đảo thứ tự FIFO của intent.
> 3. 19 cột `created_at`/`updated_at` còn lại — một writer, chỉ hiển thị, phân trang hay dọn dẹp.

#### `User` — [v3: `role` → `platform_role`, tách khỏi quyền trong project]

| Cột           | Kiểu         | Constraint               | Ghi chú                                                                    |
| ------------- | ------------ | ------------------------ | -------------------------------------------------------------------------- |
| id            | UUID         | PK                       |                                                                            |
| email         | VARCHAR(255) | UNIQUE, NOT NULL         |                                                                            |
| password_hash | VARCHAR(255) | NULLABLE                 | bcrypt hash (cost ≥ 12). **[v4.12]** NULL = tài khoản tạo bằng GitHub, chưa đặt mật khẩu (đặt qua Quên mật khẩu); đăng nhập mật khẩu khi NULL đi đúng nhánh "sai thông tin" |
| name          | VARCHAR(255) | NOT NULL                 |                                                                            |
| platform_role | ENUM         | NOT NULL, DEFAULT 'USER' | `'USER'` hoặc `'PLATFORM_ADMIN'` — **chỉ** dùng cho admin endpoints toàn hệ |
| created_at    | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()  |                                                                            |
| terms_version | VARCHAR(20)  | NULLABLE                 | **[v4.12, Plan #60 QĐ-6]** Phiên bản Điều khoản người dùng đã TÍCH Ô đồng ý lúc đăng ký (`LEGAL.termsVersion`, máy chủ ghi, không tin client); NULL ở tài khoản có trước Điều khoản. CHECK `users_terms_pair`: cùng NULL với cột dưới |
| terms_accepted_at | TIMESTAMPTZ | NULLABLE              | **[v4.12]** Lúc đồng ý — bằng chứng đồng ý theo Nghị định 13/2023/NĐ-CP (im lặng không phải đồng ý) |

> **v2 dùng `User.role` cho cả hai việc** (quản trị hệ thống và quyền trong project) nên không biểu diễn được "A là owner project X nhưng chỉ là viewer của project Y". v3 tách: `platform_role` cho hệ thống, `ProjectMember.project_role` cho từng project.

#### `ProjectMember` — [NEW: vá B12 — cộng tác nhiều người trên 1 project]

| Cột          | Kiểu        | Constraint                               | Ghi chú                                       |
| ------------ | ----------- | ---------------------------------------- | --------------------------------------------- |
| id           | UUID        | PK                                       |                                               |
| project_id   | UUID        | FK → Project ON DELETE CASCADE, NOT NULL |                                               |
| user_id      | UUID        | FK → User ON DELETE CASCADE, NOT NULL    |                                               |
| project_role | ENUM        | NOT NULL                                 | `'OWNER'`, `'MAINTAINER'`, `'DEVELOPER'`, `'VIEWER'` |
| created_at   | TIMESTAMPTZ | NOT NULL, DEFAULT NOW()                  |                                               |

```sql
CREATE UNIQUE INDEX idx_one_membership_per_user_project
ON ProjectMember (project_id, user_id);

-- Mỗi project luôn có đúng 1 OWNER
CREATE UNIQUE INDEX idx_one_owner_per_project
ON ProjectMember (project_id) WHERE project_role = 'OWNER';
```

**Ma trận quyền** (route gắn mức TỐI THIỂU bằng middleware `requireMinProjectRole`; **[v4.5]** mức phụ thuộc environment — production hay không — do service kiểm sau khi đọc env, cùng bảng thứ bậc):

| Hành động | OWNER | MAINTAINER | DEVELOPER | VIEWER |
| --------- | :---: | :--------: | :-------: | :----: |
| Xem project, flag, rollout, metrics; **[v4.9]** xem danh sách SDK key (không bao giờ thấy plaintext hay hash), xem segment | ✓ | ✓ | ✓ | ✓ |
| Tạo flag, sửa mô tả; bật/tắt, đổi variant mặc định, sửa rule ở env **non-production**; **[v4.9]** tạo segment, xoá segment không còn rule dùng, đặt `permanent` | ✓ | ✓ | ✓ | — |
| Bật/tắt, đổi variant mặc định, sửa rule ở env **production**; **[v4.5]** đổi vòng đời hay stickiness của flag (tác động mọi env); khởi tạo rollout; **[v4.9]** sửa segment (tác động MỌI environment, kể cả production), archive hàng loạt | ✓ | ✓ | — | — |
| Bấm Manual Override (PAUSE/PROMOTE/ROLLBACK) | ✓ | ✓ | — | — |
| Sửa Domain Config, provision, teardown | ✓ | ✓ | — | — |
| Nhập/đổi Cloud Credential, tạo/thu hồi SDK key | ✓ | — | — | — |
| Thêm/xóa thành viên, **[v4.11]** tạo/thu hồi lời mời, cấp/đổi/gỡ quyền của nhóm, chuyển quyền OWNER, xóa project | ✓ | — | — | — |

> Việc tồn tại optimistic lock trên flag ở v2 đã ngầm giả định nhiều người cùng sửa một project — nhưng data model lại chỉ có `owner_id`. Bảng này gỡ mâu thuẫn đó.

> **[v4.11, Plan #55, D-P48] Vai hiệu lực.** Cột "vai" của ma trận trên là **vai hiệu lực**: vai CAO NHẤT giữa hàng `ProjectMember` của người đó và các `ProjectTeamGrant` của những nhóm họ thuộc. Một chỗ duy nhất ở Service 1 (`project-access.ts`) tính nó cho mọi nơi hỏi — `requireMinProjectRole`, danh sách project, trang chủ, luồng SSE — không chỗ nào tự tính lại, và không cache: rời nhóm là mất quyền đến từ nhóm ở request kế tiếp. Grant của nhóm không bao giờ là OWNER, nên mọi hành động cột OWNER vẫn đòi đúng người chủ.

#### `Team` — [NEW v4.11, Plan #55: nhóm dùng chung cho nhiều project]

| Cột        | Kiểu        | Constraint                 | Ghi chú                                                                                  |
| ---------- | ----------- | -------------------------- | ---------------------------------------------------------------------------------------- |
| id         | UUID        | PK                         |                                                                                          |
| name       | VARCHAR(80) | NOT NULL, CHECK không rỗng | Không duy nhất: tên là nhãn của người dùng, như tên project                               |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT NOW()    | Người tạo không lưu ở đây — họ là `TeamMember` OWNER đầu tiên, và audit ghi `team.create` |

Ai đăng nhập cũng tạo được nhóm. Nhóm luôn còn ít nhất một OWNER: Service 1 giữ trong transaction có khoá hàng `teams` (`FOR NO KEY UPDATE`, như chuyển quyền sở hữu project) — một unique index chỉ nói được "nhiều nhất", không nói được "ít nhất". Xoá nhóm kéo theo thành viên, grant và lời mời của nhóm.

#### `TeamMember` — [NEW v4.11, Plan #55]

| Cột        | Kiểu        | Constraint                            | Ghi chú                                                                      |
| ---------- | ----------- | ------------------------------------- | ---------------------------------------------------------------------------- |
| id         | UUID        | PK                                    |                                                                              |
| team_id    | UUID        | FK → Team ON DELETE CASCADE, NOT NULL | UNIQUE (team_id, user_id)                                                    |
| user_id    | UUID        | FK → User ON DELETE CASCADE, NOT NULL | Có index: vai hiệu lực đi từ người sang nhóm ở mọi request vào project       |
| team_role  | ENUM        | NOT NULL                              | `'OWNER'` quản lý nhóm (thành viên, lời mời, tên), `'MEMBER'` chỉ thuộc nhóm |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT NOW()               |                                                                              |

#### `ProjectTeamGrant` — [NEW v4.11, Plan #55: project cấp một vai cho cả nhóm]

| Cột          | Kiểu        | Constraint                               | Ghi chú                                                                 |
| ------------ | ----------- | ---------------------------------------- | ----------------------------------------------------------------------- |
| id           | UUID        | PK                                       |                                                                         |
| project_id   | UUID        | FK → Project ON DELETE CASCADE, NOT NULL | UNIQUE (project_id, team_id)                                            |
| team_id      | UUID        | FK → Team ON DELETE CASCADE, NOT NULL    |                                                                         |
| project_role | ENUM        | NOT NULL, CHECK ≠ `'OWNER'`              | Chủ sở hữu luôn là MỘT người cụ thể, đổi qua `POST /transfer-ownership` |
| created_at   | TIMESTAMPTZ | NOT NULL, DEFAULT NOW()                  |                                                                         |

Chỉ OWNER của project cấp, và người cấp phải là thành viên của nhóm đó: trao project cho một nhóm mình không thuộc là trao cho người lạ.

#### `Invitation` — [NEW v4.11, Plan #55: lời mời bằng đường dẫn, không gửi mail]

| Cột          | Kiểu         | Constraint                               | Ghi chú                                                                                                                                     |
| ------------ | ------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| id           | UUID         | PK                                       |                                                                                                                                             |
| project_id   | UUID         | FK → Project ON DELETE CASCADE, NULLABLE | Đúng một trong `project_id`, `team_id` (CHECK `invitations_one_target`)                                                                     |
| team_id      | UUID         | FK → Team ON DELETE CASCADE, NULLABLE    |                                                                                                                                             |
| email        | VARCHAR(255) | NOT NULL, CHECK chữ thường               | So khớp với `User.email` (đã chữ thường ở cửa vào) bằng phép bằng                                                                           |
| project_role | ENUM         | NULLABLE                                 | Đích project: vai cấp khi nhận, không bao giờ `'OWNER'`. Đích nhóm: NULL                                                                    |
| team_role    | ENUM         | NULLABLE                                 | Đích nhóm: vai trong nhóm khi nhận. Đích project: NULL                                                                                      |
| token_hash   | CHAR(64)     | NOT NULL, UNIQUE                         | SHA-256 hex của token 256 bit. Token chỉ hiện MỘT lần cho người mời (đường dẫn `/invite/<token>`); một bản dump không nhận được lời mời nào |
| invited_by   | UUID         | FK → User ON DELETE CASCADE, NOT NULL    | Trang nhận lời mời hiện "ai mời"                                                                                                            |
| expires_at   | TIMESTAMPTZ  | NOT NULL                                 | 7 ngày sau lúc tạo                                                                                                                          |
| accepted_at  | TIMESTAMPTZ  | NULLABLE                                 | Dùng một lần                                                                                                                                |
| revoked_at   | TIMESTAMPTZ  | NULLABLE                                 | Người mời thu hồi, hoặc mời lại cùng email (lời cũ thu hồi trong cùng transaction)                                                          |
| created_at   | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                  |                                                                                                                                             |

```sql
-- Mỗi (đích, email) một lời mời ĐANG CHỜ; hết hạn không nằm trong điều kiện (now() không immutable) — mời lại
-- là thu hồi lời cũ rồi tạo lời mới trong một transaction
CREATE UNIQUE INDEX invitations_one_pending_per_project ON invitations (project_id, email)
  WHERE project_id IS NOT NULL AND accepted_at IS NULL AND revoked_at IS NULL;
CREATE UNIQUE INDEX invitations_one_pending_per_team ON invitations (team_id, email)
  WHERE team_id IS NOT NULL AND accepted_at IS NULL AND revoked_at IS NULL;
```

Vì sao không gửi mail: chi phí hạ tầng phải bằng 0 do cấu trúc (không tài khoản dịch vụ mail, không bí mật SMTP), và một đường dẫn chép được đi qua mọi kênh người mời đã có. Nhận chỉ được khi email của tài khoản đang đăng nhập trùng `email`: đường dẫn lọt sang người khác cũng không dùng được. Token sai, hết hạn, đã dùng hay đã thu hồi đều trả CÙNG 404.

#### `Environment` — [v3: vá B2 — ADR-04; v4: thêm `config_version`, `config_hash`]

| Cột            | Kiểu         | Constraint                               | Ghi chú                                                             |
| -------------- | ------------ | ---------------------------------------- | ------------------------------------------------------------------- |
| id             | UUID         | PK                                       |                                                                     |
| project_id     | UUID         | FK → Project ON DELETE CASCADE, NOT NULL |                                                                     |
| name           | VARCHAR(50)  | NOT NULL                                 | `'dev'`, `'staging'`, `'prod'` — unique theo project                |
| k8s_namespace  | VARCHAR(63)  | NOT NULL, UNIQUE                         | Namespace trên cluster. Sinh bằng `k8sNamespaceFor()` của `@udp/config`: bỏ dấu tiếng Việt, cắt phần tên project xuống 20 ký tự **trước** khi nối hậu tố, chèn 6 ký tự đầu của `project_id`, rồi mới nối `-{env}`. Ba chi tiết đó không phải tuỳ chọn phong cách — xem ghi chú dưới bảng |
| is_production  | BOOLEAN      | NOT NULL, DEFAULT false                  | Gate các hành động nguy hiểm + yêu cầu role cao hơn                 |
| rank           | INTEGER      | NOT NULL                                 | Thứ tự promotion: dev(0) → staging(1) → prod(2)                     |
| auto_deploy    | BOOLEAN      | NOT NULL, DEFAULT true                   | **[NEW v4]** `false` ⇒ webhook CI/CD ghi `DeploymentEvent` với `event_type = 'DEPLOY_PENDING'` và **không** deploy; phải có `POST /deployments/:id/approve` mới chạy (§8.3). Ghi chứ không nuốt là điểm mấu chốt: bỏ qua im lặng thì CI tưởng đã deploy, UDP không có bản ghi nào, và DORA đếm thiếu. Cùng khuôn `RolloutEvent.is_intent` — ghi ý định, thực thi tách rời. Portal đặt sẵn `false` khi `is_production` |
| config_version | INTEGER      | NOT NULL, DEFAULT 0                      | **[NEW v4 — ADR-05]** Con trỏ đọc và ETag của `/sdk/config`. **Chỉ Service 2 được ghi** (column-level GRANT). Tăng dưới row-lock, là thao tác đầu tiên của mọi transaction đổi flag |
| config_hash    | VARCHAR(64)  | NOT NULL, DEFAULT ''                     | **[NEW v4]** SHA-256 của snapshot chuẩn hóa (luật chuẩn hoá đầy đủ ở `SdkConfigResponse`, §9) — checksum **nội dung**, replica đối chiếu mỗi 60 giây. **VARCHAR chứ không CHAR [v4]:** `char(n)` được Postgres đệm dấu cách, nên `DEFAULT ''` đọc về phía ứng dụng là 64 dấu cách — một chuỗi **truthy** — trong khi `length()` trong SQL vẫn trả 0. Đã đo trên Supabase; SQL và JavaScript bất đồng là loại bug tốn hàng giờ |
| created_at     | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                  |                                                                     |

```sql
CREATE UNIQUE INDEX idx_env_name_per_project ON Environment (project_id, name);
CREATE UNIQUE INDEX idx_env_namespace ON Environment (k8s_namespace);
```

> **Vì sao quy tắc sinh namespace phải viết ra ở đây.** Bản `udp-{project}-{env}` cắt cụt bằng `slice(0, 63)` hỏng theo ba cách đã đo được: (1) tên project dài 64 ký tự làm `dev`, `staging` và `prod` ra **cùng một chuỗi** vì hậu tố env bị cắt mất — hai environment lẽ ra cô lập nhau lại dùng chung một namespace, phá thẳng ADR-04 và T10; (2) `"Dự án Bán hàng"` và `"Dứ àn Bán hàng"` cùng ra `udp-d---n-b-n-h-ng-dev` vì mọi ký tự có dấu đều thành `-`; (3) tên dài 58 hoặc 63 ký tự cho ra chuỗi **kết thúc bằng `-`**, vi phạm DNS-1123 nên API server từ chối — mà lỗi chỉ nổ lúc provisioning, rất xa chỗ gây ra nó. Cắt tên project **trước** khi nối env chặn (1); bỏ dấu chặn (2); `trim` dấu `-` hai đầu chặn (3); 6 ký tự của `project_id` chặn va chạm giữa hai project khác nhau; và `UNIQUE` ở trên là lớp cuối, vì namespace là định danh **toàn cluster** chứ không phải theo project.

> Khi tạo project, UDP tự sinh 3 environment mặc định (`dev`, `staging`, `prod`). Environment là ranh giới cô lập của: namespace K8s, SDK key, cấu hình flag, targeting rule, rollout session và DORA metrics. Tạo environment mới sau này (`POST /environments`) gọi `POST /internal/environments/:id/backfill` của Service 2 để tạo `FlagEnvConfig` (tắt) cho mọi flag đang có — v3 thiếu endpoint này nên S1 không có cách hợp lệ để tạo hàng trong bảng của S2. **[v4.11, Plan #40, D-P31]** Project đang chạy còn cần phần cluster: job `ENVIRONMENT_APPLY` bootstrap namespace/RBAC/NetworkPolicy/ResourceQuota của env mới (server-side apply cho MỌI env, idempotent), deploy adapter theo namespace trên env mới và deploy lại adapter cluster-scoped (instance theo env của lớp nền Helm); bớt environment thì ngược lại, rồi xoá namespace bằng token quản trị. Environment đã có lịch sử (audit, deploy) không xoá được (§16).

#### `RefreshSession` — [NEW v4: phiên refresh token có thu hồi được]

Trước bảng này, `POST /auth/logout` chỉ xoá cookie phía trình duyệt: ai lấy được refresh token một lần thì tự cấp access token suốt 7 ngày, và **không thao tác nào** trong hệ thống — kể cả đổi mật khẩu — làm nó chết. Cũng không có tín hiệu nào để biết token đã bị nhân bản.

| Cột | Kiểu | Constraint | Ghi chú |
| --- | ---- | ---------- | ------- |
| id             | UUID        | PK                                       | Chính là `sid` trong payload refresh token |
| user_id        | UUID        | FK → User ON DELETE CASCADE, NOT NULL    | |
| family_id      | UUID        | NOT NULL                                 | Mọi lần xoay vòng giữ nguyên family. Trình lại một token **đã bị thay thế** là bằng chứng có hai bản sao đang tồn tại ⇒ thu hồi CẢ HỌ. Đây là cách duy nhất phát hiện trộm token mà không chờ người dùng báo |
| token_hash     | CHAR(64)    | NOT NULL, UNIQUE                         | SHA-256 hex. Chỉ lưu hash: một bản dump database không cho phép mạo danh ai, cùng lý do với `password_hash`. Không cần salt vì token là chuỗi ngẫu nhiên entropy cao do server sinh, không phải thứ người dùng chọn |
| expires_at     | TIMESTAMPTZ | NOT NULL                                 | |
| revoked_at     | TIMESTAMPTZ | NULLABLE                                 | Khác NULL = đã thu hồi |
| replaced_by_id | UUID        | FK → RefreshSession ON DELETE SET NULL, NULLABLE | Dấu vết xoay vòng, để lần lại cả họ |
| user_agent     | VARCHAR(255)| NULLABLE                                 | CHỈ để hiển thị danh sách thiết bị trên Portal — client khai và giả mạo được, không dùng để xác thực |
| ip_address     | INET        | NULLABLE                                 | Như trên |
| created_at     | TIMESTAMPTZ | NOT NULL, DEFAULT NOW()                  | |

> **Ba lớp kiểm khi refresh, mỗi lớp bắt một thứ khác nhau:** (1) chữ ký JWT — token có phải do ta cấp; (2) hàng phiên — đã thu hồi chưa, còn hạn không, thứ chữ ký **không** nói được; (3) `token_hash` khớp — hàng phiên đúng là hàng của TOKEN NÀY. Thiếu lớp 3 thì `sid` là ràng buộc duy nhất, mà `sid` nằm trong payload đã ký nên token gốc và token đã xoay đều qua được.


#### `PasswordResetToken` — [NEW v4.12, Plan #60 QĐ-7: quên mật khẩu]

| Cột | Kiểu | Constraint | Ghi chú |
| --- | ---- | ---------- | ------- |
| id         | UUID        | PK                                    | |
| user_id    | UUID        | FK → User ON DELETE CASCADE, NOT NULL | |
| token_hash | CHAR(64)    | NOT NULL, UNIQUE                      | SHA-256 hex của token 32 byte. Token thật chỉ nằm trong thư, ở FRAGMENT của đường dẫn (`/reset-password#<token>`) — không vào log máy chủ nào |
| expires_at | TIMESTAMPTZ | NOT NULL                              | `AUTH.passwordResetTtlMinutes` (30 phút) |
| used_at    | TIMESTAMPTZ | NULLABLE                              | Dùng MỘT lần: đánh dấu bằng `UPDATE … WHERE used_at IS NULL AND expires_at > now()` trong cùng transaction với đổi mật khẩu. Xin thư mới thì token cũ chưa dùng bị đánh dấu luôn |
| created_at | TIMESTAMPTZ | NOT NULL, DEFAULT NOW()               | |

> Xin thư LUÔN trả 202 như nhau (có tài khoản hay không), thư gửi sau khi trả lời — thời gian phản hồi không lộ email nào đã đăng ký. Đặt lại xong thì thu hồi MỌI `RefreshSession` của người đó. Quyền: lãnh địa Service 1; S2/S3 không có quyền nào (bảng chứa hash token).

#### `UserIdentity` — [NEW v4.12, Plan #60 QĐ-8: đăng nhập bằng GitHub]

| Cột | Kiểu | Constraint | Ghi chú |
| --- | ---- | ---------- | ------- |
| id               | UUID         | PK                                    | |
| user_id          | UUID         | FK → User ON DELETE CASCADE, NOT NULL | UNIQUE cùng `provider`: một người một liên kết mỗi nhà cung cấp |
| provider         | ENUM         | NOT NULL                              | `'GITHUB'` |
| provider_user_id | VARCHAR(100) | NOT NULL                              | Id số BẤT BIẾN của GitHub — không dùng login hay email làm khoá, hai thứ đó đổi được. UNIQUE cùng `provider` |
| created_at       | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()               | |

> **Không tự liên kết theo email.** Email GitHub đã có tài khoản mật khẩu thì KHÔNG nối vào: UDP chưa xác minh email lúc đăng ký bằng mật khẩu, nên ai đó có thể đăng ký trước bằng email của người khác rồi chờ chủ thật đăng nhập GitHub để chiếm tài khoản (pre-account hijacking). Tài khoản mới tạo bằng GitHub chỉ khi người dùng đến từ trang đăng ký và đã tích ô đồng ý Điều khoản.

#### `IdempotencyKey` — [NEW v4: lop luu cua header Idempotency-Key §9]

§9 quy định mọi `POST` tạo tài nguyên tốn tiền hoặc không đảo ngược được đều nhận header `Idempotency-Key`, và nói rõ "unique partial index ở tầng database là lớp chặn thứ hai". Bảng này chính là chỗ đó — trước nó, quy định kia không có nơi nào để sống.

| Cột | Kiểu | Constraint | Ghi chú |
| --- | ---- | ---------- | ------- |
| id              | UUID         | PK                                          | |
| project_id      | UUID         | FK → Project ON DELETE CASCADE, NOT NULL    | Mọi endpoint trong bảng Idempotency-Key của §9 đều thuộc một project |
| user_id         | UUID         | FK → User ON DELETE CASCADE, NOT NULL       | **Khoá phải phân theo người gọi.** §9 chỉ nói `(project_id, endpoint, hash(body))`; nhưng `Idempotency-Key` do client tự sinh, nên hai thành viên của cùng project vô tình trùng UUID sẽ khiến người thứ hai nhận response của người thứ nhất kèm `Idempotency-Replayed: true` — hành động của họ **không xảy ra** mà giao diện báo thành công. Thêm `user_id` vào khoá đóng hẳn đường đó |
| endpoint        | VARCHAR(120) | NOT NULL                                    | Phương thức + mẫu đường dẫn. Cùng một key ở hai endpoint khác nhau là hai ý định khác nhau |
| idempotency_key | VARCHAR(120) | NOT NULL                                    | Giá trị header, UUID do client sinh. Tên đầy đủ chứ không rút gọn thành `key`: §9 cảnh báo nó **khác** `resourceIdempotencyKey` của Cloud Adapter (§4.1) — cái kia là khoá nghiệp vụ sống suốt vòng đời tài nguyên, cái này là khoá giao thức HTTP sống 24 giờ |
| body_hash       | CHAR(64)     | NOT NULL                                    | SHA-256 của body đã chuẩn hoá. Cùng key **cùng** body ⇒ phát lại response cũ; cùng key **khác** body ⇒ `422 IDEMPOTENCY_KEY_REUSED`, vì đó là lỗi lập trình của client |
| response_status | INTEGER      | NOT NULL                                    | Trạng thái HTTP đã trả lần đầu |
| response_body   | JSONB        | NOT NULL                                    | Response đã trả lần đầu, phát lại nguyên văn |
| expires_at      | TIMESTAMPTZ  | NOT NULL                                    | 24 giờ theo §9. Hàng quá hạn coi như không tồn tại |
| created_at      | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                     | |

```sql
CREATE UNIQUE INDEX idx_idempotency_scope
  ON IdempotencyKey (project_id, user_id, endpoint, idempotency_key);
```

> **Dọn hàng quá hạn không cần cron.** Chưa có hạ tầng pg-boss, nên thay vì thêm một cron chưa có chỗ chạy, mỗi lần ghi khoá mới sẽ xoá luôn các hàng đã quá hạn **của cùng `(project_id, endpoint)`**. Việc dọn vì thế tự giới hạn phạm vi, chạy đúng lúc có tải, và không để lại một job mồ côi phải nhớ. Khi §3.1 `jobs/` ra đời có thể thay bằng cron nếu cần.

#### `WebhookTokenUse` — [v4.12, Plan #61 61d-2a: Trusted Deploy, AC-11]

AC-11 đòi token OIDC của một lượt chạy CI **dùng đúng một lần**. Bảng này làm điều đó thành ràng buộc của database (**I41**), không phải một phép kiểm trong mã. Nó **không lưu token**: chỉ mã định danh của token, vì **I24** cấm token xuống database hay đĩa và luật "không ghi thân hay header" của §8.3 phủ cả header `Authorization`.

| Cột            | Kiểu         | Constraint                                      | Ghi chú                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------- | ------------ | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| id             | UUID         | PK                                              | UUIDv7 sinh ở app, như `DeploymentEvent` (§2.4: bảng append-heavy)                                                                                                                                                                                                                                                                                                                                    |
| project_id     | UUID         | FK → Project ON DELETE CASCADE, NOT NULL        |                                                                                                                                                                                                                                                                                                                                                                                                      |
| issuer         | VARCHAR(255) | NOT NULL                                        | Issuer **suy từ cấu hình** của project (provider + `tool_config`), không bao giờ từ `iss` của token: lấy discovery theo `iss` chưa xác minh là một bypass toàn phần, vì kẻ có secret HMAC tự dựng issuer của mình rồi tự ký                                                                                                                                                                             |
| token_id       | VARCHAR(255) | NOT NULL                                        | `jti` của GitHub/GitLab; CircleCI **không phát `jti`** nên dùng `oidc.circleci.com/job-id` (đã đọc tại tài liệu của họ). Thiếu cả hai ⇒ từ chối, không bao giờ để rỗng lọt vào index                                                                                                                                                                                                                    |
| pipeline_id    | VARCHAR(255) | NOT NULL                                        | Bối cảnh của lần dùng đầu, để một lượt retry nhận lại đúng kết quả cũ                                                                                                                                                                                                                                                                                                                                 |
| environment_id | UUID         | NOT NULL                                        | Như trên                                                                                                                                                                                                                                                                                                                                                                                             |
| body_digest    | VARCHAR(64)  | NOT NULL                                        | **Thứ phân biệt RETRY với REPLAY.** Chính chuỗi HMAC hex đã được kiểm, tức một digest CÓ KHOÁ của thân: trình lại với thân giống hệt từng byte là retry của CI (mạng rớt sau khi server đã commit) và phải trả lại kết quả cũ; trình lại với thân KHÁC là replay và phải bị từ chối. So theo `pipeline_id` **không đủ**, vì phép chống trùng sẵn có tính cả `environment_id` nên đổi `environment` sẽ lọt |
| deployment_id  | UUID         | NULLABLE                                        | `null` ở những lối ra không tạo lần deploy nào                                                                                                                                                                                                                                                                                                                                                        |
| used_at        | TIMESTAMPTZ  | NOT NULL, DEFAULT `clock_timestamp()`           | Đồng hồ **DATABASE**, theo ghi chú "Ai điền các cột thời gian" ở đầu mục này. Luật ở đó cho phép đồng hồ writer (một writer, không quyết định nào đọc thứ tự), nhưng hàng này là bằng chứng cho một lần cho phép deploy và sẽ bị đối chiếu với `DeploymentEvent.occurred_at` — cột duy nhất do database cấp; với độ lệch đã đo 1 567 ms, một `used_at` theo đồng hồ máy có thể nằm SAU chính sự kiện nó cho phép. Giá bằng 0. **Không có `created_at`:** hàng chỉ sinh đúng lúc dùng nên cột này thay vai nó |
| expires_at     | TIMESTAMPTZ  | NOT NULL                                        | **Dữ liệu, không phải một DEFAULT:** `exp` của chính token đã xác minh. Không được NHỎ hơn `exp`, nếu không lượt dọn xoá hàng trong lúc token còn sống và cửa sổ replay mở lại                                                                                                                                                                                                                          |

```sql
-- Tên ghim tường minh: hai chỗ trong repo bắt lỗi trùng bằng cách so TÊN index với một hằng số
CREATE UNIQUE INDEX webhook_token_uses_once ON WebhookTokenUse (issuer, token_id);
CREATE INDEX webhook_token_uses_expires_at_idx ON WebhookTokenUse (expires_at);
CREATE INDEX webhook_token_uses_project_id_used_at_idx ON WebhookTokenUse (project_id, used_at DESC);
```

> **Đường ghi dùng `ON CONFLICT DO NOTHING`, không bắt lỗi trùng khoá.** `23505` ABORT cả transaction, nên sau đó không đọc được hàng cũ để phân biệt retry với replay, và mọi thứ ghi cùng transaction mất theo — kể cả hàng audit cần cho §8.3. Thứ tự bắt buộc: HMAC đúng ⇒ xác minh token (NGOÀI transaction) ⇒ `pg_advisory_xact_lock` ⇒ chống trùng theo `pipeline_id` ⇒ chỉ khi KHÔNG trùng mới chạm bảng này. Luật tiêu token: **token bị tiêu đúng khi một `DeploymentEvent` được commit**; lối ra `duplicate` và các lối ra của rebase (`unchanged`, `skipped`) không tiêu gì.

> **Dọn bằng một hàm, không bằng quyền DELETE.** `udp_prune_webhook_token_uses(max_rows)` là `SECURITY DEFINER` với retention viết **cứng** trong thân hàm (`CICD_WEBHOOK.tokenUseRetentionDays`, chốt trôi bằng `packages/design-lint/tests/retention.test.ts`), nên `udp_s1` không truyền được "0 ngày" để xoá sạch cửa sổ chống replay. Chống replay chỉ cần giữ tới `exp` (token của ba nhà cung cấp sống vài phút); con số 7 ngày là để có dấu vết pháp y "lượt chạy nào đã cho phép lần deploy này".

#### `SdkKey` — [NEW: vá B1 — ADR-03]

| Cột            | Kiểu         | Constraint                                   | Ghi chú                                                              |
| -------------- | ------------ | -------------------------------------------- | -------------------------------------------------------------------- |
| id             | UUID         | PK                                           |                                                                      |
| environment_id | UUID         | FK → Environment ON DELETE CASCADE, NOT NULL | Key luôn gắn với đúng 1 environment                                  |
| key_type       | ENUM         | NOT NULL                                     | `'SERVER'` (local eval, nhận full rule) hoặc `'CLIENT'` (remote eval qua OFREP, **không nhận rule**) |
| key_hash       | CHAR(64)     | NOT NULL, UNIQUE                             | SHA-256 của key. **Plaintext chỉ hiện 1 lần lúc tạo, không lưu DB**  |
| key_suffix     | VARCHAR(16)  | NOT NULL                                     | **[v4]** Sáu ký tự **CUỐI**, hiển thị `udp_sk_prod_…a1b2c3`. **[v4.9]** Token đầy đủ là `udp_sk_{envSlug}_{64 hex}` (SERVER) hoặc `udp_ck_{envSlug}_{64 hex}` (CLIENT), `envSlug` = tên environment chuẩn hoá còn `[a-z0-9]` rồi cắt ở 20 ký tự (`SDK_KEY.envSlugMaxLength`); **Service 1 sinh token và hash**, Service 2 chỉ nhận `key_hash`. Token KHÔNG bao giờ được parse — `envSlug` chỉ là nhãn cho người đọc, nên đổi tên environment không làm khoá đã phát hành sai. Không phải ký tự đầu: khoá có dạng `udp_sk_{env}_{random}` nên tám ký tự đầu là `udp_sk_l` cho MỌI khoá server ở live — lưu chúng thì cột này không phân biệt được khoá nào với khoá nào, tức là hỏng đúng mục đích nó sinh ra. Stripe và GitHub cũng hiển thị đuôi |
| label          | VARCHAR(100) | NULLABLE                                     | Người dùng đặt tên: "backend prod", "mobile app"                     |
| last_used_at   | TIMESTAMPTZ  | NULLABLE                                     | Cập nhật throttled (tối đa 1 lần/phút) để phát hiện key không dùng   |
| revoked_at     | TIMESTAMPTZ  | NULLABLE                                     | Khác NULL ⇒ request mới bị từ chối ngay lập tức; stream SSE đang mở không nhận thêm dữ liệu nào và **[v4.9]** bị đóng NGAY khi replica thấy `sdkkey.revoked` trong outbox (≤ 1 vòng poll); vòng kiểm 5 giây chỉ còn là lưới dự phòng (§6.3) |
| created_by     | UUID         | FK → User, NOT NULL                          |                                                                      |
| created_at     | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                      |                                                                      |

> **[v4.9] Không có index riêng cho việc tra cứu khoá.** UNIQUE trên `key_hash` đã là một index, và guard PHẢI thấy cả khoá ĐÃ thu hồi để trả về cùng một 401 (§6.2) — một index partial `WHERE revoked_at IS NULL` không phục vụ được chính câu truy vấn của guard, nên nó chỉ là một bản sao tốn chỗ ghi.

**Khác biệt giữa hai loại key (ADR-03, v4):**

| | `SERVER` | `CLIENT` |
| - | -------- | -------- |
| Dùng ở | Backend của developer (Node/Python server) | Trình duyệt, mobile — nơi key **có thể bị đọc** |
| Chế độ | **Local evaluation**: nhận toàn bộ rule, đánh giá tại chỗ | **Remote evaluation (OFREP)**: gửi context, nhận kết quả đã đánh giá; **không rule nào rời server** |
| Endpoint | `GET /sdk/config`, `GET /sdk/stream` (delta), **[v4.9]** `POST /sdk/stats` | `POST /ofrep/v1/evaluate/flags`, `POST /ofrep/v1/evaluate/flags/{key}`, `GET /sdk/stream?mode=notify` (chỉ báo đổi); **[v4.9]** KHÔNG có `/sdk/stats` — OFREP một-flag đếm phía server |
| Rate limit | 100 req/phút/key (config); **[v4.1]** mở stream 1 000 lần/phút/key và tối đa 1 000 stream SSE đồng thời/key/replica — limiter riêng; không giới hạn eval vì eval là in-process; **[v4.9]** báo cáo stats 1 000/phút/khoá ở **bucket riêng** (`RATE_LIMIT.sdk.statsPerKey`) | 600 req/phút/**(key, IP)**; **[v4.6]** đứng SAU trần 1 200 req/phút/IP (chặn token rác — trục (key, IP) băm nguyên header nên mỗi token rác là một bucket mới mà vẫn tốn một lần tra khoá); kết quả bulk cache LRU theo `(env, configVersion, ngữ nghĩa evaluator, hash(context))`, trần số mục VÀ trần byte; tối đa 5 stream SSE đồng thời/IP |
| PII | Có thể nhận danh sách userId (backend tin cậy) | Không bao giờ nhận rule; chỉ nhận `value / variant / reason` |
| Kết quả | Một evaluator chung (§6.5) — kết quả **giống hệt** nhau cho cùng context | |

> **Vì sao phải phân biệt:** nếu SDK chạy trong trình duyệt tải về rule targeting, đó là **rò rỉ dữ liệu cá nhân của người dùng cuối**. v3 định "lược PII" rồi vẫn gửi rule; v4 không gửi rule cho CLIENT key nữa — đúng cách LaunchDarkly, Unleash Edge và flagd làm.

#### `Project` — [UPDATED: thêm cột `metadata`]

| Cột              | Kiểu         | Constraint                | Ghi chú                                                                                                                   |
| ---------------- | ------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| id               | UUID         | PK                        |                                                                                                                           |
| owner_id         | UUID         | FK → User, NOT NULL       | Denormalized từ `ProjectMember` role OWNER — giữ để query nhanh                                                           |
| name             | VARCHAR(255) | NOT NULL                  |                                                                                                                           |
| repo_url         | VARCHAR(500) | NULLABLE                  | Có nếu IMPORT_EXISTING                                                                                                    |
| creation_mode    | ENUM         | NOT NULL                  | 'CREATE_NEW', 'IMPORT_EXISTING'                                                                                           |
| language_runtime | VARCHAR(50)  | NOT NULL                  | 'nodejs', 'python', 'java'...                                                                                             |
| status           | ENUM         | NOT NULL, DEFAULT 'DRAFT' | 'DRAFT', 'PROVISIONING', 'ACTIVE', 'ERROR', 'DELETED'                                                                     |
| metadata         | JSONB        | NULLABLE                  | `{ clusterId, clusterName, apiEndpoint, region, provisionedAt }` — ghi sau khi CloudAdapter.provisionCluster() thành công |
| created_at       | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()   |                                                                                                                           |
| resource_quota   | JSONB        | NOT NULL                  | **[NEW — vá B14]** `{ maxNodes, maxNodeSize, maxDatabases, maxLoadBalancers, maxStorageGb }` — trần tài nguyên adapter được phép tạo         |
| expires_at       | TIMESTAMPTZ  | NULLABLE                  | **[vá B14]** TTL môi trường lab; hành động khi quá hạn do `expiry_action` quyết định                                       |
| expiry_action    | ENUM         | NOT NULL                  | **[NEW v4]** `'WARN'` (chỉ cảnh báo, mặc định cho BYOC) hoặc `'TEARDOWN'` (tự dọn, mặc định cho MANAGED). **Không bao giờ** tự teardown tài nguyên trong tài khoản BYOC nếu có environment `is_production` đã deploy — xem §4.4 |
| cluster_access   | JSONB        | NULLABLE                  | **[NEW v4 — ADR-06]** `{ mode: 'direct' \| 'agent', apiEndpoint, caData, controlPlaneSA }` — **không** chứa token           |
| domain_set_version | INTEGER    | NOT NULL, DEFAULT 0       | **[NEW v4]** Optimistic lock cho cả tập DomainConfig — xem `DomainConfig`                                                  |
| repo_scan        | JSONB        | NULLABLE                  | **[v4.11, Plan #48, D-P36]** Kết quả quét repo MỚI NHẤT của Import Existing (§11.2): phát hiện, đề xuất, `flagLevelReady` — thẻ "Sẵn sàng cho flag-level rollout" đọc nó; không lưu token |
| build_settings   | JSONB        | NULLABLE                  | **[v4.12, Plan #61, D-P54]** Cài đặt build (`buildSettingsSchema`): chiến lược (`auto`/`dockerfile`/`buildpacks`), thư mục build, Dockerfile, ngôn ngữ, bước test (`default`/`custom`/`none`), danh tính build (chỉ mã định danh: ARN vai trò, provider Workload Identity + service account, client/tenant id); **[61d-1]** `signing`: khoá ký CÔNG KHAI kèm URI khoá KMS (khoá bí mật ở KMS của khách), chữ ký tương thích, chế độ bắt buộc. NULL = mặc định; không bao giờ chứa khoá bí mật |
| updated_at       | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()   |                                                                                                                           |

```sql
CREATE UNIQUE INDEX idx_project_name_per_owner
  ON Project (owner_id, name) WHERE status <> 'DELETED';
```

> **Vì sao unique theo chủ sở hữu chứ không toàn hệ thống.** `ERROR_CATALOG.DUPLICATE_RESOURCE` lấy ví dụ mở đầu là "tên project trùng", nhưng trước index này **không ràng buộc nào** cưỡng chế điều đó — tài liệu hứa một thứ database không giữ. Phạm vi là `(owner_id, name)`: hai người dùng khác nhau vẫn được đặt tên giống nhau, vì tên project là nhãn riêng của họ chứ không phải định danh toàn cầu. Điều kiện `WHERE status <> 'DELETED'` để xoá rồi tạo lại cùng tên vẫn được — nếu không, soft-delete sẽ âm thầm chiếm giữ tên vĩnh viễn.

> **Soft-delete:** `status = 'DELETED'` — Project không bị xóa khỏi DB, giữ để audit. Bảng con cascade hard-delete, trừ **ba** bảng sổ `ProvisionedResource`, `DeploymentEvent` và `AuditLog` — cả ba dùng `ON DELETE RESTRICT`, xem §2.3.

> **Quota là cưỡng chế, không phải gợi ý:** mọi Cloud Adapter và Domain Adapter nhận `resource_quota` trong params và **phải** từ chối request vượt trần trước khi gọi SDK cloud. Kiểm tra hai lớp: Zod validate ở API, và assertion trong `AdapterRegistry.invoke()`. Lý do: trong mô hình BYOC, một bug về vòng lặp provisioning tiêu tiền thật của developer chứ không phải của platform.

#### `CloudCredential`

| Cột               | Kiểu      | Constraint                               | Ghi chú                                |
| ----------------- | --------- | ---------------------------------------- | -------------------------------------- |
| id                | UUID      | PK                                       |                                        |
| project_id        | UUID      | FK → Project ON DELETE CASCADE, NOT NULL |                                        |
| provider          | ENUM      | NOT NULL                                 | 'AWS', 'GCP', 'AZURE'                  |
| mode              | ENUM      | NOT NULL                                 | 'BYOC', 'MANAGED'                      |
| region            | VARCHAR(64) | NOT NULL, CHECK `^[a-z][a-z0-9-]{1,62}$` | **[v4.11]** Region đích (`ap-southeast-1`, `asia-southeast1`, `southeastasia`). Mỗi Cloud Adapter phục vụ MỘT region, nên credential thiếu nó thì `validate`/`preflight` không gọi được adapter nào; cấu hình cloud của project là bộ (provider, region, credential), thay cả bộ trong một `PUT /cloud` |
| encrypted_payload | TEXT      | NOT NULL                                 | Ciphertext AES-256-GCM (base64) — xem §4.3 |
| encrypted_dek     | TEXT      | NOT NULL                                 | **[NEW]** DEK riêng của project, đã bọc bởi KEK — envelope encryption |
| kek_version       | INTEGER   | NOT NULL, DEFAULT 1                      | **[NEW]** Phiên bản KEK dùng để bọc DEK — cho phép rotation không downtime |
| auth_kind         | ENUM        | NOT NULL                               | **[NEW v4]** `AWS_ROLE`, `AWS_KEY`, `GCP_WIF`, `GCP_KEY`, `AZURE_FEDERATED`, `AZURE_SECRET` — để Portal cảnh báo khi dùng khóa tĩnh. **Enum chứ không phải bảng danh mục:** tập này bị chặn trên bởi `CloudProvider` vốn đã là enum, nên thêm một nhà cung cấp đã cần migration — một bảng riêng không tránh được migration nào mà chỉ thêm một join. Chỉ số "0 file" của C2 (I28) nói về Domain Adapter, không nói về Cloud Adapter |
| nonce             | CHAR(24)  | NOT NULL                                 | IV 96-bit của AES-GCM, sinh ngẫu nhiên mỗi lần ghi. **[v4.10] Lưu HEX**, không phải base64: 12 byte hex là đúng 24 ký tự, còn base64 chỉ 16 nên `CHAR(24)` đệm 8 dấu cách và nonce đọc lại sai — GCM vỡ lúc giải mã, im lặng |
| auth_tag          | CHAR(24)  | NOT NULL                                 | GCM authentication tag — phát hiện ciphertext bị sửa đổi. **[v4.10] Lưu BASE64**: 16 byte base64 là đúng 24 ký tự, còn hex là 32 nên tràn cột. Hai cột cạnh nhau buộc HAI kiểu mã hoá khác nhau, và `authTagLength` chốt 16 byte lúc giải mã |
| dek_version       | INTEGER   | NOT NULL, DEFAULT 1                      | **[NEW v4]** Cho phép xoay DEK (re-encrypt payload) độc lập với xoay KEK |
| fingerprint       | CHAR(64)  | NOT NULL                                 | **[NEW]** SHA-256 của `accessKeyId`/`clientId`/`client_email` — so sánh credential mà không giải mã |
| last_validated_at | TIMESTAMPTZ | NULLABLE                                 | **[NEW]** Lần cuối `validateCredential()` thành công |
| is_active         | BOOLEAN   | NOT NULL, DEFAULT false                  |                                        |
| created_by        | UUID      | FK → User, NOT NULL                      | **[NEW]** Ai nhập credential này — bắt buộc cho audit |
| created_at        | TIMESTAMPTZ | NOT NULL, DEFAULT NOW()                  |                                        |

```sql
-- Chống race condition: chỉ 1 credential active per project tại mọi thời điểm
CREATE UNIQUE INDEX idx_one_active_credential_per_project
ON CloudCredential (project_id)
WHERE is_active = true;
```

```typescript
/**
 * [v4] Hai họ credential. Họ FEDERATED là mặc định khuyến nghị cho BYOC:
 * UDP không giữ bí mật dài hạn nào của khách, chỉ giữ định danh của role/pool;
 * khách thu hồi bằng cách xóa trust policy. Họ STATIC là phương án dự phòng
 * (lab, tài khoản không cho phép tạo role) và luôn hiển thị cảnh báo trên Portal.
 */
type CloudCredentialPayload =
  | AwsRolePayload | AwsStaticKeyPayload
  | GcpWorkloadIdentityPayload | GcpServiceAccountKeyPayload
  | AzureFederatedPayload | AzureClientSecretPayload;

// auth_kind trong bang la HINH CHIEU TRUY VAN DUOC cua `kind` duoi day: cung
// mot su that, hai dinh dang. Anh xa la co hoc va hai chieu — kebab-case cua
// JSON doi thanh SCREAMING_SNAKE cua Postgres enum (aws-role <-> AWS_ROLE), nen
// khong ai phai nho mot bang tra. Giu hai dinh dang vi moi ben deu dung quy uoc
// cua no; ep mot ben theo ben kia se lam mot trong hai trong la lac.
// ---- AWS ----
interface AwsRolePayload {            // khuyến nghị
  kind: "aws-role";
  roleArn: string;                    // role trong tài khoản khách, trust policy tin UDP + ExternalId
  externalId: string;                 // sinh ngẫu nhiên theo project, hiển thị để khách dán vào trust policy
  region: string;
}                                     // UDP gọi sts:AssumeRole → credential 1 giờ, không lưu
interface AwsStaticKeyPayload {       // dự phòng
  kind: "aws-key";
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  sessionToken?: string;
}

// ---- GCP ----
interface GcpWorkloadIdentityPayload { // khuyến nghị
  kind: "gcp-wif";
  projectId: string;
  region: string;
  workloadIdentityPoolProvider: string; // projects/N/locations/global/workloadIdentityPools/udp/providers/udp
  serviceAccountEmail: string;          // SA của khách mà pool được phép impersonate
}                                       // UDP đổi OIDC token của chính nó lấy access token 1 giờ
interface GcpServiceAccountKeyPayload { // dự phòng
  kind: "gcp-key";
  serviceAccountJson: Record<string, unknown>;
  projectId: string;
  region: string;
}

// ---- Azure ----
interface AzureFederatedPayload {     // khuyến nghị
  kind: "azure-federated";
  tenantId: string;
  clientId: string;                   // app registration của khách có federated credential tin OIDC issuer của UDP
  subscriptionId: string;
  resourceGroup: string;              // RG do KHÁCH tạo trước và cấp quyền — tránh vòng "UDP cần quyền tạo RG"
  region: string;
}
interface AzureClientSecretPayload {  // dự phòng
  kind: "azure-secret";
  tenantId: string;
  clientId: string;
  clientSecret: string;
  subscriptionId: string;
  resourceGroup: string;
  region: string;
}
```

> **Với họ FEDERATED, `encrypted_payload` vẫn được mã hóa** (roleArn/externalId không phải bí mật cấp cao nhưng là thông tin nhạy cảm), và `fingerprint` = SHA-256 của `roleArn` / `serviceAccountEmail` / `clientId`. UDP tự có một identity (IAM user hoặc OIDC issuer `https://udp.example/oidc`) làm chủ thể được tin; §4.3 mô tả trust policy mẫu cho từng cloud.

#### `DomainCatalog` — [NEW v4: bảng tham chiếu thay cho enum `DomainType`]

Danh sách domain **không** nằm trong DDL. Nó nằm ở đây, và các hàng được đồng bộ từ bản khai nền tảng `DOMAIN_CATALOG_SEED` (`@udp/config/domains`) bằng danh tính owner; lúc khởi động core-backend chỉ **kiểm** mọi adapter của registry có domain đang dùng được ở đây (`domain-catalog.sync.ts`, §3.1). **[v4.12, Plan #64]** Câu cũ "đồng bộ từ registry lúc mỗi service khởi động" chưa từng đúng với mã: ghi dữ liệu nền tảng lúc khởi động đòi role service có quyền ghi bảng, trái ma trận writer §1.2. Lý do đầy đủ ở §5.3: enum trong DDL là bản sao thứ hai của một danh sách mà registry đã sở hữu, và là bản sao khiến "thêm domain mới" kéo theo một migration, phá vỡ chỉ số **0 file** của C2.

| Cột           | Kiểu         | Constraint              | Ghi chú                                                                                     |
| ------------- | ------------ | ----------------------- | ------------------------------------------------------------------------------------------- |
| domain_type   | VARCHAR(50)  | PK                      | `CICD`, `CONTAINER_REGISTRY`, `INFRA`, `GITOPS`, `MONITORING`, `LOGGING`, `TRACING`, `SERVICE_MESH`, `INGRESS`, `SECRETS`, `SECURITY`, `POLICY`, `DATABASE`, `PROGRESSIVE_DELIVERY`, `COST`, `ARTIFACT_REGISTRY` — **16 domain**, khớp `DomainType` ở §5.2 và danh mục §5.5 |
| tier          | ENUM         | NOT NULL                | `'CORE'`, `'STANDARD'`, `'ADVANCED'` — dùng để nhóm trên UI                                 |
| display_name  | VARCHAR(100) | NOT NULL                | Tên hiển thị, lấy từ bản khai                                                               |
| default_order | INTEGER      | NOT NULL                | Chỉ để sắp xếp hiển thị và phá hòa trong cùng một bậc topo; **không** quyết định thứ tự deploy — thứ tự đó do đồ thị capability sinh ra (§5.3) |
| is_available  | BOOLEAN      | NOT NULL, DEFAULT true  | Gỡ một domain khỏi bản khai đặt cờ này thành `false` thay vì xóa hàng, để `DomainConfig` lịch sử không mất khóa ngoại |

**Quy tắc đồng bộ (bất biến I29, §13.3)** **[v4.12, Plan #64]** viết lại theo mã: `syncDomainCatalog` (`@udp/db`) `UPSERT` một hàng cho mỗi domain của bản khai `DOMAIN_CATALOG_SEED`, rồi đặt `is_available = false` cho hàng không còn trong bản khai; bản khai rỗng là lỗi, không phải lệnh tắt hết. **Không bao giờ `DELETE`** — xóa hàng sẽ phá khóa ngoại của những `DomainConfig` đã tồn tại. Một hàm, hai chỗ gọi, cùng danh tính owner: job `udp-migrate` (luôn chạy, không phụ thuộc `UDP_SEED`) và seed (cho những đường dựng database không qua job đó: `test:scratch`, `verify-chain`, `pnpm db:seed`). Ba service chỉ có `SELECT` trên bảng (§1.2), nên không endpoint nào ghi được nó: database từ chối với `42501`, không chỉ là code không gọi. Lúc khởi động core-backend kiểm **một chiều** — mọi adapter của registry có domain trong catalog và đang dùng được (`assertRegistryCoveredByCatalog`), lệch thì không khởi động. Chiều ngược (domain còn dùng được mà không còn adapter nào) không được kiểm — §16.

#### `DomainConfig` — [v4: 16 domain qua khóa ngoại tới `DomainCatalog`, unique theo project, optimistic lock cho cả tập]

| Cột               | Kiểu         | Constraint                               | Ghi chú                                                                                     |
| ----------------- | ------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------- |
| id                | UUID         | PK                                       |                                                                                             |
| project_id        | UUID         | FK → Project ON DELETE CASCADE, NOT NULL |                                                                                             |
| domain_type       | VARCHAR(50)  | FK → DomainCatalog, NOT NULL             | **Khóa ngoại, không phải enum.** 16 giá trị của `DomainType` (§5.2), danh mục ở §5.5. Khóa ngoại chặn giá trị lạ đúng như enum nhưng thêm domain mới không cần migration — xem §5.3 để biết vì sao điều đó là điều kiện cần của chỉ số **0 file** ở C2. v3 liệt kê 8 giá trị ở đây, 15 ở §5.2 và 7 ở §3.1; v4 thống nhất một nguồn: bản khai `DOMAIN_CATALOG_SEED`, mà registry phải khớp lúc khởi động (**[v4.12, Plan #64]**; câu cũ "nguồn duy nhất là adapter registry" chưa từng đúng với mã) |
| is_enabled        | BOOLEAN      | NOT NULL, DEFAULT false                  | Bật/tắt domain                                                                              |
| domain_status     | ENUM         | NOT NULL, DEFAULT 'PENDING'              | `'PENDING'`, `'DEPLOYING'`, `'ACTIVE'`, `'SWITCHING'`, `'RECONFIGURING'`, `'TEARINGDOWN'`, `'BLOCKED'`, `'ERROR'` |
| selected_tool     | VARCHAR(100) | NULLABLE                                 | `'github-actions'`, `'prometheus-grafana'`...                                               |
| tool_config       | JSONB        | NULLABLE                                 | Validate bằng Zod theo `(domain_type, selected_tool)`; trường đánh dấu `secret` trong schema được mã hóa như §4.3 trước khi lưu |
| last_error        | JSONB        | NULLABLE                                 | **[NEW v4]** Lỗi gần nhất của domain này — `{ step, message, adapterResult }`, đã lược bỏ credential. Tách khỏi `ProvisioningJob.last_error` vì một job đổi nhiều domain có thể hỏng từng phần (§8.6, I32): job báo lỗi chung, cột này nói domain NÀO hỏng |
| adapter_version   | VARCHAR(20)  | NULLABLE                                 | **[NEW v4]** Phiên bản adapter/chart đã deploy — để `upgrade()` và `detectDrift()` (§5.2) |
| webhook_secret    | JSONB        | NULLABLE                                 | **[v4.11, Plan #36]** Chỉ hàng CICD: secret HMAC ký webhook (§8.3). UDP SINH (32 byte), không phải trường `configSchema`; `EncryptedCredential` niêm phong như §4.3 (AAD `cicd:webhook \| project`), không bao giờ lên dây ở GET |
| oidc_required     | BOOLEAN      | NOT NULL, DEFAULT false                  | **[v4.12, Plan #61 61d-2a]** Chỉ hàng CICD: Trusted Deploy đã bắt buộc chưa (AC-11). Cùng lý lẽ với `webhook_secret` (UDP quyết, không phải trường `configSchema`) và một lý do cứng hơn: đường ghi duy nhất của `tool_config` là `replaceDomains`, vốn ghi đè TOÀN PHẦN và chỉ chạy khi project còn sửa được, nên một cờ nằm trong đó bị xoá im lặng mỗi lần lưu cấu hình domain và không bao giờ tự bật được cho project đang chạy. Cờ sống trên hàng CICD nên đổi `selected_tool` phải đưa nó về `false`: ý nghĩa của nó phụ thuộc nhà cung cấp |
| updated_at        | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                  |                                                                                             |

```sql
CREATE UNIQUE INDEX idx_domain_per_project ON DomainConfig (project_id, domain_type);
```

> **Optimistic lock cho cả tập:** `Project.domain_set_version INTEGER` tăng mỗi lần `PUT /domains` được chấp nhận; request mang `lastKnownDomainSetVersion`, lệch ⇒ 409. Không có nó, hai PUT đồng thời cùng qua validator (mỗi cái hợp lệ so với trạng thái cũ) rồi đánh nhau ở job.

> **domain_status độc lập với Project.status** — partial failure handling: 1 domain fail không ảnh hưởng domain khác; domain **phụ thuộc** vào domain lỗi được đánh dấu `BLOCKED` (không phải `ERROR`) để người dùng biết nguyên nhân gốc.

#### `CapabilityBinding` — [NEW v4: persist đầu ra của adapter]

v3 để `CapabilityBinding` sống trong `ctx.resolved` của worker; worker restart giữa bậc `DOMAINS` là mất hết, và bên tiêu thụ không có cách nào đọc lại endpoint sau này.

| Cột              | Kiểu         | Constraint                                    | Ghi chú                                                     |
| ---------------- | ------------ | --------------------------------------------- | ----------------------------------------------------------- |
| id               | UUID         | PK                                            |                                                             |
| domain_config_id | UUID         | FK → DomainConfig ON DELETE CASCADE, NOT NULL | Adapter nào cung cấp                                        |
| environment_id   | UUID         | FK → Environment, NULLABLE                    | NULL = binding cluster-scoped (Istio control plane, operator) |
| capability_id    | VARCHAR(50)  | NOT NULL                                      | `'metrics.query'`, `'mesh.traffic-split'`…                  |
| provided_by      | VARCHAR(100) | NOT NULL                                      | `'monitoring:prometheus-grafana'`                           |
| schema_version   | VARCHAR(10)  | NOT NULL                                      | Phiên bản hợp đồng của capability (semver) — bên tiêu thụ kiểm tương thích |
| endpoint         | VARCHAR(500) | NULLABLE                                      | `'http://prometheus-server.udp-system:9090'`                |
| attributes       | JSONB        | NULLABLE                                      | Thuộc tính bổ sung; khóa có hậu tố `_secret` được mã hóa   |
| updated_at       | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                       |                                                             |

```sql
CREATE UNIQUE INDEX idx_binding_unique
ON CapabilityBinding (domain_config_id, capability_id, COALESCE(environment_id::text, ''));
```

#### `CapabilityPreference` — [NEW v4: lựa chọn của người dùng khi `AMBIGUOUS_PROVIDER`]

| Cột              | Kiểu         | Constraint                               | Ghi chú                                          |
| ---------------- | ------------ | ---------------------------------------- | ------------------------------------------------ |
| id               | UUID         | PK                                       |                                                  |
| project_id       | UUID         | FK → Project ON DELETE CASCADE, NOT NULL |                                                  |
| capability_id    | VARCHAR(50)  | NOT NULL                                 |                                                  |
| provider_tool_id | VARCHAR(100) | NOT NULL                                 | `'monitoring:prometheus-grafana'` được chọn làm nguồn `metrics.query` |

```sql
CREATE UNIQUE INDEX idx_capability_pref ON CapabilityPreference (project_id, capability_id);
```

#### `FeatureFlag` — [v3: tách định nghĩa khỏi cấu hình theo environment; thêm variant]

Bảng này chỉ giữ phần **không đổi giữa các environment**: key, kiểu dữ liệu, tập variant, thuộc tính stickiness.

| Cột                  | Kiểu         | Constraint                               | Ghi chú                                                                       |
| -------------------- | ------------ | ---------------------------------------- | ----------------------------------------------------------------------------- |
| id                   | UUID         | PK                                       |                                                                               |
| project_id           | UUID         | FK → Project ON DELETE CASCADE, NOT NULL |                                                                               |
| key                  | VARCHAR(255) | NOT NULL                                 | Định danh trong code: `dark-mode`                                             |
| description          | TEXT         | NULLABLE                                 |                                                                               |
| flag_type            | ENUM         | NOT NULL                                 | `'BOOLEAN'`, `'STRING'`, `'NUMBER'`, `'JSON'`                                 |
| default_variant_id   | UUID         | FK → FlagVariant, NULLABLE (NOT NULL khi ACTIVE) | Variant trả về khi không rule nào khớp và env không override. FK thật. FK này **không cần `DEFERRABLE` [v4]:** vì cột NULLABLE nên tạo gọn trong một transaction theo ba bước `INSERT flag (NULL)` → `INSERT variant` → `UPDATE flag`. (Hệ thống **có** dùng deferred ở chỗ khác: constraint trigger chặn xóa variant, §2.4.) Quyền sở hữu — variant phải thuộc chính flag này — do trigger giữ, vì FK không diễn đạt được điều đó |
| lifecycle_status     | ENUM         | NOT NULL, DEFAULT 'DRAFT'                | `'DRAFT'`, `'ACTIVE'`, `'ARCHIVED'` — vòng đời của **định nghĩa** flag        |
| stickiness_attribute | VARCHAR(100) | NOT NULL, DEFAULT 'targetingKey'         | **[vá B8; v4 đổi mặc định]** Thuộc tính dùng để hash. Mặc định `targetingKey` theo chuẩn OpenFeature; có thể đổi sang `accountId`, `sessionId` |
| permanent            | BOOLEAN      | NOT NULL, DEFAULT false                  | **[NEW]** Flag vận hành dài hạn (kill-switch) — miễn cảnh báo stale           |
| activated_at         | TIMESTAMPTZ  | NULLABLE (NOT NULL khi ACTIVE: CHECK + trigger trg_flag_activated_at) | **[v4.9]** Mốc lần chuyển sang ACTIVE gần nhất (INSERT thẳng ACTIVE, hoặc DRAFT/ARCHIVED → ACTIVE); ACTIVE → ACTIVE giữ mốc. Do **trigger DB** `trg_flag_activated_at` (BEFORE INSERT OR UPDATE, hàm `udp_set_flag_activated_at()` SECURITY INVOKER) đặt cho MỌI writer, code không ghi. CHECK `feature_flags_active_has_activated_at`: flag ACTIVE luôn có mốc. Flag ACTIVE có trước v4.9 được backfill theo audit kích hoạt gần nhất, không có thì `updated_at` (chỉ có thể muộn hơn thật). Tuổi của UNUSED/SETTLED đo từ mốc này (§6.7) |
| created_at           | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                  |                                                                               |
| updated_at           | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                  | Optimistic lock cho thao tác sửa **định nghĩa**                               |

```sql
CREATE UNIQUE INDEX idx_flag_key_per_project ON FeatureFlag (project_id, key);
```

> **`is_enabled` không nằm ở đây.** Bật/tắt là thuộc tính *của một environment*, nên nằm ở `FlagEnvConfig`. `lifecycle_status = 'ARCHIVED'` mới là trạng thái toàn cục (SDK ở mọi env ngừng đánh giá).

#### `FlagVariant` — [NEW: vá B7 — đúng mô hình OpenFeature]

| Cột     | Kiểu         | Constraint                                   | Ghi chú                                              |
| ------- | ------------ | -------------------------------------------- | ---------------------------------------------------- |
| id      | UUID         | PK                                           |                                                      |
| flag_id | UUID         | FK → FeatureFlag ON DELETE CASCADE, NOT NULL |                                                      |
| key     | VARCHAR(100) | NOT NULL                                     | `'on'`, `'off'`, `'treatment-a'` — unique theo flag  |
| value   | JSONB        | NOT NULL                                     | Phải khớp `flag_type` — validate ở tầng app          |

```sql
CREATE UNIQUE INDEX idx_variant_key_per_flag ON FlagVariant (flag_id, key);
```

> **Chặn xóa variant còn được tham chiếu (v4):** `PUT /flags/:id/variants` từ chối (**409** `VARIANT_IN_USE`, `retryable: true` — mã RIÊNG, không dùng chung với `ORPHAN_RULE`. Hai tình huống khác nhau đúng ở chỗ người gọi cần biết: lưu rule trỏ variant lạ là **sai nội dung request**, gửi lại vẫn hỏng (422); còn xoá variant đang dùng là **request đúng, trạng thái xung đột**, gỡ rule đang trỏ tới nó rồi thử lại là được. Gộp một mã sẽ mất `retryable` và `suggestedAction`) nếu variant bị bỏ đang là `default_variant_id` của flag/env-config hoặc xuất hiện trong `serve` của bất kỳ rule nào (kiểm bằng truy vấn JSONB `serve @> ...`). v3 chỉ chặn ở chiều rule → variant.

> **Vì sao cần variant thay vì nhét giá trị vào rule:** OpenFeature trả về `ResolutionDetails { value, variant, reason }`. Không có `variant` thì (a) không debug được vì sao user thấy giá trị đó, (b) **không gắn nhãn metrics theo nhánh flag được — tức là không làm được đóng góp C1**, (c) đổi giá trị của một nhánh phải sửa từng rule thay vì sửa một chỗ. Flag `BOOLEAN` được tự sinh 2 variant `on`/`off` khi tạo.

#### `FlagEnvConfig` — [NEW: vá B2 — cấu hình flag theo từng environment]

| Cột                 | Kiểu         | Constraint                                   | Ghi chú                                                                 |
| ------------------- | ------------ | -------------------------------------------- | ----------------------------------------------------------------------- |
| id                  | UUID         | PK                                           |                                                                         |
| flag_id             | UUID         | FK → FeatureFlag ON DELETE CASCADE, NOT NULL |                                                                         |
| environment_id      | UUID         | FK → Environment ON DELETE CASCADE, NOT NULL |                                                                         |
| is_enabled          | BOOLEAN      | NOT NULL, DEFAULT false                      | `false` ⇒ SDK bỏ qua flag, trả về giá trị mặc định viết trong code       |
| default_variant_id  | UUID         | FK → FlagVariant, NULLABLE                   | Override variant mặc định của flag cho riêng env này. **FK thật** (v3 dùng chuỗi key nên có thể trỏ variant đã xóa và làm evaluator crash — §6.5) |
| updated_at          | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                      | **Optimistic lock ở mức env** — sửa rule ở `dev` không chặn người sửa `prod` |
| is_tracked          | BOOLEAN      | NOT NULL, DEFAULT false                      | **[v4.3]** Flag đang được gắn nhãn `ff` ở environment này — tập `trackedFlags` của snapshot (§6.6) là các hàng `true` của environment. Chỉ `track`/`untrack` của Service 2 ghi, bằng SQL thô trong transaction ADR-05 (không đẩy `updated_at`: gắn nhãn không phải lần sửa cấu hình của người dùng). Trần `MAX_TRACKED_FLAGS_PER_ENV` = 3 đếm dưới row-lock của environment |

```sql
CREATE UNIQUE INDEX idx_flagenv_unique ON FlagEnvConfig (flag_id, environment_id);
-- [v4.3] Đếm trần tracked và lưới gỡ nhãn của S3 chỉ đọc phần nhỏ này
CREATE INDEX flag_env_configs_tracked_idx ON FlagEnvConfig (environment_id) WHERE is_tracked;
CREATE INDEX idx_flagenv_by_env ON FlagEnvConfig (environment_id) WHERE is_enabled = true;
```

#### `FlagTargetingRule` — [v4: tách "ai khớp" khỏi "phục vụ gì"; phân phối theo trọng số]

v3 mô hình hóa rule là *hoặc* `PERCENTAGE` *hoặc* `ATTRIBUTE_BASED`, không có "điều kiện + phân phối". Hệ quả: không làm được "10% người dùng ở VN", và chia 3 variant 33/33/34 bằng chuỗi rule cho ra 33/22/45 vì rule thứ hai chỉ nhận 67% còn lại. LaunchDarkly, Unleash (variants), flagd (`fractional`) đều mô hình hóa **rule → phục vụ một variant hoặc một phân phối theo trọng số**. v4 làm đúng như vậy.

| Cột                 | Kiểu         | Constraint                                     | Ghi chú                                                                       |
| ------------------- | ------------ | ---------------------------------------------- | ----------------------------------------------------------------------------- |
| id                  | UUID         | PK                                             |                                                                               |
| flag_env_config_id  | UUID         | FK → FlagEnvConfig ON DELETE CASCADE, NOT NULL | Rule là của một environment                                                   |
| rule_type           | ENUM         | NOT NULL                                       | **Ai khớp**: `'ALL'` (mọi người), `'USER_BASED'`, `'ATTRIBUTE_BASED'`, `'SEGMENT'` |
| condition           | JSONB        | NOT NULL                                       | Validate bằng Zod theo `rule_type`; `{}` với `ALL`                            |
| serve               | JSONB        | NOT NULL                                       | **Phục vụ gì**: `{ kind: 'variant', variantId }` hoặc `{ kind: 'distribution', weights: [{ variantId, weight }] }` với tổng `weight` = 100 000 (đơn vị 0,001%) |
| bucket_salt         | VARCHAR(36)  | NOT NULL                                       | Sinh 1 lần khi tạo rule; hai rule phân phối khác nhau chọn hai nhóm khác nhau |
| description         | VARCHAR(255) | NULLABLE                                       |                                                                               |
| priority            | INTEGER      | NOT NULL                                       | Nhỏ hơn = ưu tiên cao hơn. **[v4.1]** KHÔNG unique — hai rule hoà nhau là hợp lệ, nên thứ tự chuẩn của cả evaluator lẫn `config_hash` là `(priority, id)`; thiếu vế `id` thì hai tiến trình băm cùng nội dung theo hai thứ tự khác nhau |

```sql
CREATE INDEX idx_rule_flagenv_priority ON FlagTargetingRule (flag_env_config_id, priority ASC);
-- Không thể FK từ JSONB; tính toàn vẹn variantId được cưỡng chế bằng trigger
-- + validator ở Service 2, và FlagVariant chặn xóa khi còn được tham chiếu (§6.7 ORPHAN_RULE).
```

> **[v4.6]** Khối dưới là hình của v4. Hiện thực ở `@udp/shared-types/condition.ts` chặt hơn: `ATTRIBUTE_BASED.all` là union phân biệt theo `operator` — mỗi toán tử đúng MỘT kiểu `value` (bảng ở §6.5), `.strict()` mọi nhánh, và hai chế độ GHI/ĐỌC của cùng một định nghĩa. Mọi giới hạn nằm ở `CONDITION_LIMITS` (`@udp/config`).

```typescript
const conditionSchemas = {
  ALL: z.object({}),

  USER_BASED: z.object({ userIds: z.array(z.string()).min(1).max(10_000) }),

  ATTRIBUTE_BASED: z.object({
    // AND của nhiều điều kiện — v3 chỉ có một điều kiện mỗi rule
    all: z.array(z.object({
      attribute: z.string(),
      operator: z.enum([
        "eq", "neq", "in", "nin", "gt", "gte", "lt", "lte",
        "contains", "startsWith", "endsWith", "semverGt", "semverLt", "regex",
      ]),
      value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
    })).min(1).max(20),
  }),

  SEGMENT: z.object({ segmentId: z.string().uuid() }),
};

// Giữ union THÔ ở một biến riêng: `.superRefine()` trả về ZodEffects, mất `.options`
// và không lồng được vào một discriminatedUnion khác. Ai cần duyệt các nhánh thì
// dùng biến này.
const serveUnion = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("variant"), variantId: z.string().uuid() }),
  z.object({
    kind: z.literal("distribution"),
    weights: z.array(z.object({
      variantId: z.string().uuid(),
      weight: z.number().int().min(0).max(100_000),   // 0,001% mỗi đơn vị ⇒ hỗ trợ 0.5%
    })).min(1),
  }),
]);

// Kiểm tổng đặt ở CẤP UNION, không đặt trong một nhánh.
// [v4 — sửa lỗi kỹ thuật] Bản trước viết `.refine()` bên trong nhánh `distribution`.
// Cách đó KHÔNG CHẠY: `.refine()` trả ZodEffects, mà `z.discriminatedUnion` chỉ nhận
// ZodObject. Đã kiểm chứng trên zod 3.25: lỗi lúc chạy
// "Cannot read properties of undefined (reading 'kind')".
const serveSchema = serveUnion.superRefine((d, ctx) => {
  if (d.kind !== "distribution") return;
  const sum = d.weights.reduce((a, w) => a + w.weight, 0);
  if (sum !== 100_000) {
    ctx.addIssue({ code: "custom", message: "Tổng trọng số phải bằng 100 000" });
  }
});

// variantId phải thuộc flag cha; FlagVariant.value phải khớp FeatureFlag.flag_type
const FLAG_TYPE_VALIDATORS = {
  BOOLEAN: z.boolean(),
  STRING: z.string(),
  NUMBER: z.number(),
  JSON: z.record(z.unknown()),   // ánh xạ sang resolveObjectValue của OpenFeature
};
```

> **Canary flag-level (C1) dưới mô hình này:** một rule `ALL` (hoặc `SEGMENT`) với `serve.distribution = [{ on: p }, { off: 100000 − p }]`. Service 3 chỉ đổi `p`. Vì `bucket_salt` không đổi, tăng p là *mở rộng* nhóm cũ (bất biến I1). `RolloutSession.targeting_rule_id` trỏ đúng rule này và `baseline_percentage` lưu p trước rollout để rollback về đúng chỗ, không phải về 0.

> **Trường `sensitive` của v3 bị bỏ:** với CLIENT key không có rule nào rời server (ADR-03), nên không cần đánh dấu rule nào là nhạy cảm nữa.

#### `Segment` — [NEW v4: bảng bị thiếu trong v3 dù đã có `rule_type = SEGMENT`]

| Cột         | Kiểu         | Constraint                               | Ghi chú                                                        |
| ----------- | ------------ | ---------------------------------------- | -------------------------------------------------------------- |
| id          | UUID         | PK                                       |                                                                |
| project_id  | UUID         | FK → Project ON DELETE CASCADE, NOT NULL | Segment thuộc **project**, dùng chung mọi environment          |
| name        | VARCHAR(100) | NOT NULL                                 | Unique theo project                                            |
| description | VARCHAR(255) | NULLABLE                                 |                                                                |
| created_at  | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                  |                                                                |
| conditions  | JSONB        | NOT NULL, CHECK `segments_conditions_shape` [v4.6] | `{ all: AttributeCondition[], userIds: string[] }` — cả hai khoá BẮT BUỘC (CHECK ở database). Khớp ⇔ `userIds` chứa `targetingKey` HOẶC (`all` **không rỗng** VÀ mọi điều kiện đúng) — segment cả hai rỗng khớp KHÔNG AI (§6.5) |
| updated_at  | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                  | Optimistic lock                                                |

```sql
CREATE UNIQUE INDEX idx_segment_name ON Segment (project_id, name);
```

> Quy tắc: segment **không** tham chiếu segment khác (không đệ quy — v3 nói "độ sâu 3" nhưng không có bảng để biểu diễn); xóa segment bị chặn khi còn rule tham chiếu; **[v4.9]** mỗi lần TẠO, SỬA và XOÁ segment ghi một dòng `ConfigChangeLog(change_type = 'segment.updated')` cho **MỌI environment** của project — không chỉ env có rule dùng segment đó — vì snapshot và `config_hash` của mọi env đều chứa mọi segment; payload là `{ segment }` hoặc `{ absentSegmentId }`. Sửa `conditions` khi có rule dùng segment đó đang rollout ⇒ 409 `ROLLOUT_IN_PROGRESS`; xoá khi còn rule dùng ⇒ 409 `SEGMENT_IN_USE`; tối đa 100 segment và 4 MiB tổng `conditions` (đo bằng `octet_length(conditions::text)`) mỗi project ⇒ 422 `QUOTA_EXCEEDED`; body ghi tối đa 16 MiB.

#### `FlagEvaluationStat` — [NEW: vá B15 — phát hiện stale flag]

SDK gửi báo cáo tổng hợp (không gửi từng lần đánh giá) mỗi 60 giây. **Service 2 gộp trong bộ nhớ theo replica và flush theo lô 15 giây** bằng một `INSERT ... ON CONFLICT DO UPDATE SET eval_count = eval_count + EXCLUDED.eval_count` nhiều hàng — v3 UPSERT trực tiếp mỗi báo cáo: 500 instance × 200 flag × 2 variant ≈ 3 300 UPDATE/giây dồn vào **cùng vài hàng** của giờ hiện tại (hot-row contention). Đánh giá trả `DISABLED`/`ERROR` (không có variant) được đếm với `variant_key = '__disabled__'` / `'__error__'` để `UNUSED` và `SETTLED` tính đúng. **[v4.9]** Bucket là giờ Service 2 **NHẬN** báo cáo, theo UTC — không tin đồng hồ máy khách; lúc flush, các mục của cùng lô được JOIN sang flag/environment rồi `GROUP BY` để một câu UPSERT không chạm cùng một hàng hai lần; bộ đếm trong bộ nhớ có trần (`SDK_STATS.ingest.maxPendingEntries`), vượt thì báo cáo mới bị bỏ chứ không làm phình tiến trình. Rollup 6 giờ một lần gộp hàng GIỜ cũ hơn 92 ngày thành hàng NGÀY. Phía provider là **at-most-once**: timeout hay phản hồi mơ hồ ⇒ BỎ lô đó, không thử lại (đếm thiếu chỉ làm chốt archive dễ dãi hơn; đếm trùng làm một flag đã chết trông như còn sống, và đó là kết luận sai chứ không phải kết luận thận trọng); phía Service 2, lô flush lỗi database được `restore` về bộ đếm để thử lại ở lượt sau. `__error__` chỉ đếm cho flag CÓ trong snapshot (cấu hình hỏng, sai kiểu); `FLAG_NOT_FOUND` và `PROVIDER_NOT_READY` KHÔNG đếm, còn mục trỏ tới flag vắng hoặc DRAFT vào `ignored` của phản hồi 202. OFREP một-flag đếm phía server; OFREP **bulk không đếm** (§16).

| Cột            | Kiểu         | Constraint                                   | Ghi chú                                                    |
| -------------- | ------------ | -------------------------------------------- | ---------------------------------------------------------- |
| id             | UUID         | PK                                           |                                                            |
| flag_id        | UUID         | FK → FeatureFlag ON DELETE CASCADE, NOT NULL |                                                            |
| environment_id | UUID         | FK → Environment ON DELETE CASCADE, NOT NULL |                                                            |
| variant_key    | VARCHAR(100) | NOT NULL                                     | Biết nhánh nào đang thực sự được phục vụ                   |
| eval_count     | BIGINT       | NOT NULL, DEFAULT 0                          | Cộng dồn                                                   |
| bucket_hour    | TIMESTAMPTZ  | NOT NULL                                     | Cắt theo giờ — **[v4.9]** giữ 92 ngày (`SDK_STATS.retention.hourlyDays` = `query.maxDays` + 2, để cửa sổ 90 ngày theo múi giờ dương vẫn còn đủ hàng giờ ở đầu cửa sổ) rồi rollup xuống ngày |

```sql
CREATE UNIQUE INDEX idx_evalstat_bucket
ON FlagEvaluationStat (flag_id, environment_id, variant_key, bucket_hour);
```

> **Ứng dụng:** (1) Portal cảnh báo *stale flag* — flag `ACTIVE` nhưng 30 ngày không có lượt đánh giá nào, hoặc 100% lượt đánh giá rơi vào cùng một variant trong 14 ngày ⇒ đề xuất cleanup, đúng bước cuối trong vòng đời flag mà đề cương đã nêu. (2) **[v4.9]** Chặn **archive** nhầm flag còn được code gọi (409 `FLAG_RECENTLY_EVALUATED`, §6.7). (3) Là cơ sở cho biểu đồ phân bố variant trong Rollout Dashboard.

#### `FlagEvaluationStatDaily` — bảng gộp theo ngày của `FlagEvaluationStat`

Một hàng cho mỗi (flag, environment, variant, ngày UTC), là hàm thuần của bảng giờ: `eval_count` là tổng các hàng giờ trong ngày, `last_bucket_hour` là `bucket_hour` lớn nhất trong ngày có `eval_count > 0`. Bảng được duy trì trong **cùng một câu UPSERT** với bảng giờ (`upsertStatsSql`) nên không bao giờ lệch khỏi nó — một job gộp định kỳ sẽ có cửa sổ lệch mà câu đọc stale không được phép thấy. Lý do tồn tại: câu gộp của Cleanup Center quét cửa sổ 30 ngày ở độ phân giải giờ (864 000 hàng ở 200 flag × 3 env × 2 variant) và đo CI 01/12/2026 cho p95 `/flags/stale` 513,8 ms, vượt ngưỡng 500 ms; index phủ làm nó chậm hơn (planner chọn index-only scan một luồng thay vì quét song song). Câu đọc nay lấy các ngày trọn từ bảng này và chỉ đọc hàng giờ ở ba ngày chứa ngưỡng 30/14/7 ngày — ngưỡng không căn theo ngày nên ngày chứa mỗi ngưỡng phải giữ độ phân giải giờ mới đúng ngữ nghĩa cũ. Hàng quét giảm còn ~92 000 và kết quả trùng khớp tuyệt đối với câu quét thẳng bảng giờ (sổ nợ `stale-perf`). Job rollup retention (gộp hàng giờ quá 92 ngày) không chạm bảng này: ngày bị gộp đã có tổng đúng từ lúc ghi.

| Cột              | Kiểu         | Constraint                                   | Ghi chú                                                                 |
| ---------------- | ------------ | -------------------------------------------- | ----------------------------------------------------------------------- |
| id               | UUID         | PK                                           |                                                                         |
| flag_id          | UUID         | FK → FeatureFlag ON DELETE CASCADE, NOT NULL |                                                                         |
| environment_id   | UUID         | FK → Environment ON DELETE CASCADE, NOT NULL |                                                                         |
| variant_key      | VARCHAR(100) | NOT NULL                                     |                                                                         |
| eval_count       | BIGINT       | NOT NULL, DEFAULT 0                          | Tổng `eval_count` của các hàng giờ trong ngày                           |
| bucket_day       | TIMESTAMPTZ  | NOT NULL                                     | 00:00 UTC của ngày (`date_trunc('day', bucket_hour, 'UTC')`)            |
| last_bucket_hour | TIMESTAMPTZ  | NULLABLE                                     | `bucket_hour` lớn nhất trong ngày có `eval_count > 0`; NULL khi cả ngày toàn đếm 0 — câu đọc lọc `eval_count > 0` nên hàng đó không xuất hiện |

```sql
CREATE UNIQUE INDEX idx_evalstat_daily_bucket
ON FlagEvaluationStatDaily (flag_id, environment_id, variant_key, bucket_day);
```

#### `ConfigChangeLog` — [ADR-05: outbox lan truyền cấu hình flag; v4: con trỏ là `config_version`]

Append-only. Mỗi thay đổi cấu hình flag ghi **một dòng ở đây trong cùng transaction** với thay đổi thật, **sau** khi đã tăng `Environment.config_version` (thứ tự bắt buộc — ADR-05).

| Cột            | Kiểu         | Constraint                                   | Ghi chú                                                             |
| -------------- | ------------ | -------------------------------------------- | ------------------------------------------------------------------- |
| id             | BIGSERIAL    | PK                                           | Chỉ để hiển thị — **không dùng làm con trỏ đọc**                   |
| environment_id | UUID         | FK → Environment ON DELETE CASCADE, NOT NULL |                                                                     |
| config_version | INTEGER      | NOT NULL                                     | **Con trỏ đọc.** Giá trị `Environment.config_version` **sau** thay đổi này. Liên tục theo environment vì được cấp dưới row-lock giữ tới commit |
| change_type    | VARCHAR(50)  | NOT NULL                                     | `flag.created`, `flag.updated`, `flag.archived`, `rule.replaced`, `rule.ramped`, `envconfig.toggled`, `rollout.tracked`, `rollout.untracked`, `variant.updated`, `segment.updated`, `sdkkey.revoked`, `environment.backfilled`. **[v4.1]** `rule.ramped` do Service 3 ghi khi ramp trọng số (C1), tách khỏi `rule.replaced` của người sửa rule — để sổ kiểm toán trả lời được thay đổi nào do rollout gây ra. Tập này có chốt: danh sách chạy được `CONFIG_CHANGE_TYPES` trong `@udp/shared-types` phải trùng đúng nó (design-lint) |
| payload        | JSONB        | NOT NULL                                     | Delta đầy đủ — replica cập nhật cache mà không phải đọc lại toàn bộ. **[v4.1]** Hình dạng `{ flag: <entry hình dạng dây §9> }`; áp delta = thay entry cùng `key`. `rule.ramped` mang thêm `rolloutSessionId` để truy ngược rollout nào đã ramp mà không phải join sang bảng của S3. **[v4.3]** `rollout.tracked`/`rollout.untracked` mang `{ trackedFlags: string[] }` — TOÀN BỘ tập tracked của environment sau thay đổi, đã sắp; áp delta = thay tập. Thứ tự triển khai như mọi `change_type` mới: replica (bên đọc) trước, writer sau (§16) **[v4.6]** Ghi lên một flag VẮNG khỏi snapshot (DRAFT, §6.7) ⇒ `{ absentFlagKey }` — áp = xoá entry cùng key nếu có; poller và stream chiếu thành `kind: "flagAbsent"`, KHÔNG đếm là payload hỏng. **[v4.9]** `segment.updated` ⇒ `{ segment: {id, all, userIds} }` hoặc `{ absentSegmentId }` khi segment đã bị xoá (poller và stream chiếu thành kind `segment` / `segmentAbsent`; áp = thay hoặc xoá segment cùng id); `sdkkey.revoked` ⇒ `{ sdkKeyId }` — KHÔNG sinh phần tử nào (`changes: []`), và `configHash` của event là hash snapshot tính lại (nội dung không đổi, chỉ version tiến). **[v4.11, Plan #40]** `environment.backfilled` ⇒ `{ addedFlagKeys: string[] }` (đã sắp) — MỘT dòng mang nhiều flag, không vừa khuôn `{ flag }`, nên replica áp bằng snapshot (lý do `bulk-change`, không đếm vào breaker, như `too-large`). |
| actor_user_id  | UUID         | FK → User, NULLABLE                          | **[NEW v4]** Ai đổi (NULL = Service 3 khi rollout) — trả lời "vì sao user thấy X" theo cả chiều thời gian |
| created_at     | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                      | Để dọn                                                              |

```sql
CREATE UNIQUE INDEX idx_changelog_cursor ON ConfigChangeLog (environment_id, config_version);
CREATE INDEX idx_changelog_prune  ON ConfigChangeLog (created_at);
```

> **Vì sao con trỏ là `config_version` chứ không phải `id` hay `xid8`:** xem ADR-05(b). Tóm tắt: `id` phản ánh thứ tự bắt đầu transaction nên có thể bị bỏ sót; `xid8` (v3.2) đúng nhưng thừa và có thể sai thứ tự so với version; `config_version` được cấp dưới row-lock giữ tới commit nên **thứ tự version = thứ tự commit**, không có cửa sổ để lọt (bất biến I15b), và hổng trong chuỗi là tín hiệu để lấy snapshot (I18).

> **Dọn dẹp:** job nền của Service 2 (`prune.job.ts`) xoá dòng cũ hơn 7 ngày, mỗi giờ, theo lô. Replica offline lâu hơn sẽ thấy hổng và tự lấy snapshot đầy đủ (I18). **[v4.1]** Không role nào có `DELETE` trên bảng này: S2 gọi hàm `udp_prune_config_change_log(max_rows)` — `SECURITY DEFINER`, `search_path` cố định, **retention 7 ngày viết cứng trong hàm** (S2 không truyền được "0 ngày" để xoá sạch sổ), `EXECUTE` chỉ cấp cho `udp_s2`, và I22 kiểm quyền trên hàm.

#### `RolloutSession` — [v3: gắn environment, gắn variant, có optimistic lock và control mode]

| Cột                        | Kiểu         | Constraint                                   | Ghi chú                                                                    |
| -------------------------- | ------------ | -------------------------------------------- | -------------------------------------------------------------------------- |
| id                         | UUID         | PK                                           | Dùng làm rolloutId trong URL `/rollouts/:id`                               |
| project_id                 | UUID         | FK → Project ON DELETE CASCADE, NOT NULL     |                                                                            |
| environment_id             | UUID         | FK → Environment, NOT NULL                   | **[NEW]** Rollout luôn thuộc về đúng 1 environment                         |
| flag_env_config_id         | UUID         | FK → FlagEnvConfig, NULLABLE                 | Bắt buộc khi `rollout_scope = 'FLAG_LEVEL'`                                |
| targeting_rule_id          | UUID         | FK → FlagTargetingRule, NULLABLE             | **[NEW v4]** Rule có `serve.distribution` mà Service 3 điều chỉnh. v3 dùng `session.ruleId` trong code nhưng không có cột — executor không biết PATCH rule nào |
| target_variant_id          | UUID         | FK → FlagVariant, NULLABLE                   | Variant đang được rollout dần (bắt buộc với `FLAG_LEVEL`)                  |
| baseline_percentage        | NUMERIC(5,2) | NULLABLE                                     | **[NEW v4]** Phần trăm của `target_variant` **trước** rollout. Rollback đưa về đây, không phải về 0 — nếu flag đã ổn định ở 30% thì rollback không được tắt luôn 30% đó. **[v4.2]** Do **Service 1 ghi lúc tạo session** (đọc trọng số hiện tại của `target_variant` trong rule); Service 3 chỉ đọc — cột này không nằm trong tám cột S3 được ghi (§1.2) — và **HOLD với lý do rõ** khi NULL, vì không biết rollback về đâu thì không được bắt đầu |
| rollout_scope              | ENUM         | NOT NULL                                     | `'FLAG_LEVEL'`, `'SERVICE_LEVEL'`                                          |
| strategy                   | ENUM         | NOT NULL                                     | `'CANARY'`, `'ATTRIBUTE_SPLIT'`, `'BLUE_GREEN'` — xem ghi chú đổi tên §7.2 |
| control_mode               | ENUM         | NOT NULL                                     | **[NEW — ADR-01]** `'udp-driven'` hoặc `'tool-driven'`                     |
| workload_name              | VARCHAR(253) | NULLABLE                                     | **[NEW]** Tên Deployment/Rollout trên K8s — trước đây thiếu, không định vị được tài nguyên |
| status                     | ENUM         | NOT NULL, DEFAULT 'PENDING'                  | `'PENDING'`, `'IN_PROGRESS'`, `'PAUSED'`, `'DONE'`, `'FAILED'`             |
| current_traffic_percentage | NUMERIC(5,2) | NOT NULL, DEFAULT 0                          | **[CHANGED]** dùng NUMERIC để biểu diễn được 0.5%                          |
| version_new                | VARCHAR(255) | NULLABLE                                     | **[CHANGED]** NULL với `FLAG_LEVEL` (cùng một image)                       |
| version_old                | VARCHAR(255) | NULLABLE                                     |                                                                            |
| traffic_match              | JSONB        | NULLABLE                                     | **[v4.11, Plan #51]** `{ header, value }` — ATTRIBUTE_SPLIT ở `SERVICE_LEVEL`: request khớp đi phiên bản mới; NULL với `FLAG_LEVEL` (nhóm lấy từ điều kiện rule) |
| thresholds                 | JSONB        | NOT NULL                                     | `{ errorRate, latencyP99Ms, relativeErrorRate?, minErrors?, maxConsecutiveBreaches }` — `relativeErrorRate` = hệ số so với baseline (vd 1.5), `minErrors` = số lỗi tối thiểu trước khi coi là breach (chống độ phân giải kém ở traffic thấp). v3 có `minRequests` trùng với `warm_up_requests` — bỏ |
| metric_queries             | JSONB        | NULLABLE                                     | **[vá B10]** Override truy vấn mặc định khi app dùng tên metric riêng      |
| step_percent               | NUMERIC(5,2) | NOT NULL                                     | % tăng mỗi lần promote                                                     |
| step_interval_seconds      | INTEGER      | NOT NULL, DEFAULT 300                        | Thời gian **tối thiểu ở mỗi bậc trước khi promote** — chống promote quá nhanh. **Không** chặn phân tích metric |
| analysis_interval_seconds  | INTEGER      | NOT NULL, DEFAULT 30                         | **[NEW v4]** Chu kỳ phân tích metric, độc lập với dwell time. v3 gộp hai khái niệm nên sau mỗi promote không có phép đo nào trong 5 phút, MTTD tối thiểu 10 phút — tự phá lập luận của C1 |
| metric_window_seconds      | INTEGER      | NOT NULL, DEFAULT 60                         | **[NEW v4]** Cửa sổ `rate()`; validator bắt buộc ≥ 4 × scrape interval của nguồn metric (probe trả về scrape interval) |
| warm_up_requests           | INTEGER      | NOT NULL, DEFAULT 100                        | Request tối thiểu **ở nhánh mới trong cửa sổ** trước khi evaluate          |
| max_duration_seconds       | INTEGER      | NOT NULL, DEFAULT 86400                      | Quá hạn ⇒ `FAILED` với `fail_reason = 'EXPIRED'` và **revert về baseline** |
| last_step_at               | TIMESTAMPTZ  | NULLABLE                                     | **[NEW v4]** Lần cuối traffic đổi; phép đo chỉ tính từ `last_step_at + metric_window + scrape_lag` để không lẫn dữ liệu bậc trước |
| last_decision              | JSONB        | NULLABLE                                     | **[NEW v4]** `{ decision, reason, at, breach, breachStreak, breachAt, metricSnapshot, detail }` (**[v4.12]** `detail` là lý do dạng mã + số, như `rollout_events.reason_detail`; hàng cũ không có trường thì đọc là `null`) — cập nhật mỗi tick; **[v4.2]** `at` là epoch ms của đồng hồ Service 3 (cùng đồng hồ với `analysis_interval`), `breachAt` là mốc của lần vượt ngưỡng **được đếm** gần nhất — chuỗi "liên tiếp" nối từ đó (§7.5), `metricSnapshot` đúng hình dạng `latestMetricSnapshot` của §9; ghi bằng điều kiện "lease còn của mình", **không** đẩy `version` (một quyết định HOLD không phải side effect, và version là token đang được S2 giữ); **không** ghi `RolloutEvent(HOLD)` mỗi 30 giây (v3 sẽ sinh ~2 880 dòng/ngày/session) |
| version                    | INTEGER      | NOT NULL, DEFAULT 0                          | **[NEW — vá B5]** Optimistic lock **và fencing token** cho lease           |
| claimed_by                 | VARCHAR(100) | NULLABLE                                     | **[NEW — ADR-05]** Định danh worker đang giữ lease                        |
| claimed_until              | TIMESTAMPTZ  | NULLABLE                                     | **[NEW — ADR-05]** Lease hết hạn lúc nào — thay `pg_advisory_lock`        |
| fail_reason                | ENUM         | NULLABLE                                     | `'AUTO_ROLLBACK'`, `'MANUAL'`, `'EXPIRED'`, **`'DEPENDENCY_DOWN'`** [v4] — không rollback được vì Service 2 không phản hồi quá `rollbackRetrySeconds` (§7.6). Tách riêng khỏi `AUTO_ROLLBACK` vì đây là **thất bại của cơ chế an toàn**, phải cảnh báo P1 chứ không phải một lần rollback bình thường. **[v4.3]** Giá trị này nói "S2 không phản hồi", KHÔNG nói "traffic giữ nguyên": kill-switch áp được thì `current_traffic_percentage` = baseline và có `DeploymentEvent(ROLLBACK)` mang `via: "kill-switch"` cùng `intendedFailReason`; không áp được thì traffic ở nguyên mức cũ. S2 sống mà từ chối (4xx) thì không vào nhánh này — session HOLD với lý do |
| created_by                 | UUID         | FK → User, NOT NULL                          | **[NEW]** Cho audit                                                        |
| created_at                 | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                      |                                                                            |
| updated_at                 | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                      |                                                                            |

```sql
-- v2 giới hạn 1 rollout/project; v3 nới thành 1 rollout cho mỗi (environment, workload)
-- vì rollout ở dev và prod là hai việc độc lập.
CREATE UNIQUE INDEX idx_one_active_rollout_per_target
ON RolloutSession (environment_id, COALESCE(workload_name, ''), COALESCE(flag_env_config_id::text, ''))
WHERE status IN ('PENDING', 'IN_PROGRESS', 'PAUSED');

-- [v4.4] Mỗi FLAG tối đa một rollout sống, bất kể workload: nhãn `ff` theo flag
-- (§6.6), nên hai rollout cùng flag đo cùng một cặp series; và Service 2 kiểm
-- fencing theo lease của chính session gọi — hai session cùng rule PATCH xen kẽ.
-- Chặn ở database vì hai request tạo đồng thời đều qua phép kiểm đọc-rồi-ghi.
CREATE UNIQUE INDEX idx_one_active_rollout_per_flag
ON RolloutSession (flag_env_config_id)
WHERE flag_env_config_id IS NOT NULL AND status IN ('PENDING', 'IN_PROGRESS', 'PAUSED');

CREATE INDEX idx_rollout_session_project
ON RolloutSession (project_id, status, created_at DESC);

-- Hàng đợi công việc của reconciler — GỒM CẢ PAUSED, vì intent RESUME/ROLLBACK
-- trên session đang PAUSED cũng phải được xử lý (v3 bỏ sót ⇒ RESUME không bao giờ chạy)
CREATE INDEX idx_rollout_claimable
ON RolloutSession (status, claimed_until) WHERE status IN ('PENDING', 'IN_PROGRESS', 'PAUSED');
```

#### `RolloutEvent` — [v3: thêm `intent`, phân biệt ý định và hành động đã thực thi]

| Cột                | Kiểu         | Constraint                                      | Ghi chú                                                        |
| ------------------ | ------------ | ----------------------------------------------- | -------------------------------------------------------------- |
| id                 | UUID         | PK                                              |                                                                |
| session_id         | UUID         | FK → RolloutSession ON DELETE CASCADE, NOT NULL | Nhóm mọi event của cùng 1 rollout cycle                        |
| action             | ENUM         | NOT NULL                                        | `'PROMOTE'`, `'ROLLBACK'`, `'PAUSE'`, `'RESUME'`, `'COMPLETE'`, `'EXPIRE'`, `'DEPENDENCY_DOWN'` — **không có `HOLD`**: HOLD là trạng thái của tick, lưu ở `RolloutSession.last_decision` |
| is_intent          | BOOLEAN      | NOT NULL, DEFAULT false                         | **[NEW]** `true` = người dùng yêu cầu (S1 ghi); `false` = đã thực thi xong trên cluster (S3 ghi) |
| traffic_percentage | NUMERIC(5,2) | NOT NULL                                        | % traffic tại thời điểm event                                  |
| metric_snapshot    | JSONB        | NULLABLE                                        | **[v4.2]** Đúng hình `latestMetricSnapshot` của §9 — cùng một hình với `last_decision.metricSnapshot`: `{ canary, baseline, zScore, queries, windowSeconds, at }` |
| reason             | VARCHAR(255) | NULLABLE                                        | **[NEW]** Vì sao — `"errorRate 0.08 > threshold 0.05"`         |
| reason_detail      | JSONB        | NULLABLE                                        | **[v4.12]** Cùng lý do ở dạng mã + số (`decisionDetailSchema` của `@udp/shared-types`: `NO_DATA`, `WARMING_UP`, `SETTLING`, `WITHIN_THRESHOLDS`, `BREACH` kèm nguyên nhân có số, `MANUAL_ONLY`). S3 ghi ở sự kiện đến từ một vòng phân tích (lên bậc, tự rollback); Portal viết câu theo ngôn ngữ người xem từ đây, `reason` còn là nhật ký máy chủ và lý do gửi Service 2. NULL ở hàng cũ và sự kiện vận hành (Plan #60 QĐ-1) |
| triggered_by       | ENUM         | NOT NULL                                        | `'MANUAL'`, `'AUTO'`                                           |
| processed_at       | TIMESTAMPTZ  | NULLABLE                                        | **[NEW v4]** Chỉ có nghĩa với event `is_intent = true`: thời điểm Service 3 đã nhặt và thực thi ý định đó. NULL = còn chờ. Đây là cột mà `idx_rollout_event_pending_intent` lọc, và `processed_at − created_at` cho độ trễ từ lúc người dùng bấm tới lúc traffic thật đổi (E5) |
| caused_by_event_id | UUID         | FK → RolloutEvent ON DELETE CASCADE, NULLABLE   | **[NEW v4]** Event thực thi này đang thi hành intent nào. NULL = reconciler tự quyết. Nhờ cột này `triggered_by` trở thành **suy ra được** thay vì nguồn sự thật thứ ba, quy trách nhiệm là chính xác thay vì suy đoán theo thời gian, và hiệu hai `created_at` cho thẳng độ trễ từ lúc người dùng bấm tới lúc traffic thật đổi — con số §8.5 cần cho **E5** mà trước đó không đo được |
| actor_user_id      | UUID         | FK → User, NULLABLE                             | **[NEW]** Ai bấm nút, NULL nếu AUTO                            |
| created_at         | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                         |                                                                |

```sql
CREATE INDEX idx_rollout_event_session ON RolloutEvent (session_id, created_at DESC);

-- Reconciler tìm intent chưa xử lý
-- [v4.2] Khớp index Prisma sinh ra: (session_id, is_intent, processed_at) — vị từ của reconciler
-- là `is_intent AND processed_at IS NULL`, không phải chỉ `is_intent`
CREATE INDEX idx_rollout_event_pending_intent
ON RolloutEvent (session_id, is_intent, processed_at);
```

> **Vì sao tách `is_intent`:** trong v2, cả Portal lẫn Service 3 đều ghi `RolloutEvent` và đều apply K8s ⇒ có thể xảy ra: người dùng bấm ROLLBACK, đồng thời reconciler đang giữa chừng một PROMOTE ⇒ hai lệnh ghi đè nhau trên cluster. v3: Portal chỉ ghi *intent*; Service 3 đọc intent, thực thi, rồi ghi event thực thi. Một writer duy nhất tới K8s.

#### `ProvisioningJob` — [vá B4 — ADR-02; v4: lease + fencing, thêm state hủy và compensation thất bại]

| Cột               | Kiểu        | Constraint                               | Ghi chú                                                                  |
| ----------------- | ----------- | ---------------------------------------- | ------------------------------------------------------------------------ |
| id                | UUID        | PK                                       | Trùng với job id của pg-boss (truyền `id` khi `send`)                    |
| project_id        | UUID        | FK → Project ON DELETE CASCADE, NOT NULL |                                                                          |
| job_type          | ENUM        | NOT NULL                                 | `'PROVISION'`, `'TEARDOWN'`, `'DOMAIN_APPLY'`, **[v4.11, Plan #40]** `'ENVIRONMENT_APPLY'` (thêm/bớt MỘT environment trên cluster đang chạy, D-P31) |
| state             | ENUM        | NOT NULL, DEFAULT 'QUEUED'               | `'QUEUED'`, `'NETWORK'`, `'CLUSTER'`, `'CLUSTER_ACCESS'`, `'DOMAINS'`, `'DONE'`, `'CANCEL_REQUESTED'`, `'COMPENSATING'`, `'COMPENSATION_FAILED'`, `'FAILED'` |
| payload           | JSONB       | NOT NULL                                 | Tham số đầu vào để resume được sau restart                               |
| estimated_cost    | JSONB       | NULLABLE                                 | **[NEW v4]** Bản ước tính người dùng đã xác nhận ở bước Preview — đối chiếu sau |
| last_error        | JSONB       | NULLABLE                                 | `{ step, message, adapterResult }` — đã lược bỏ credential               |
| attempt           | INTEGER     | NOT NULL, DEFAULT 0                      | Chỉ để hiển thị; pg-boss `retryLimit` là điều kiện dừng                  |
| version           | INTEGER     | NOT NULL, DEFAULT 0                      | **[NEW v4]** Fencing token — **mọi** UPDATE đều `WHERE version = $expected` |
| claimed_by        | VARCHAR(100)| NULLABLE                                 | **[NEW v4]** Worker đang giữ lease                                       |
| claimed_until     | TIMESTAMPTZ | NULLABLE                                 | **[NEW v4]** Lease 5 phút, gia hạn cùng nhịp với `touch()` của pg-boss   |
| heartbeat_at      | TIMESTAMPTZ | NULLABLE                                 | Chỉ để hiển thị — heartbeat của pg-boss mới là cơ chế phát hiện job chết |
| created_at        | TIMESTAMPTZ | NOT NULL, DEFAULT NOW()                  |                                                                          |
| updated_at        | TIMESTAMPTZ | NOT NULL, DEFAULT NOW()                  |                                                                          |

```sql
CREATE UNIQUE INDEX idx_one_active_job_per_project
ON ProvisioningJob (project_id)
WHERE state NOT IN ('DONE', 'FAILED', 'COMPENSATION_FAILED');
```

> **Không còn `created_resources JSONB`:** sổ tài nguyên là bảng riêng `ProvisionedResource` bên dưới, mỗi tài nguyên một hàng, ghi **trước** khi gọi cloud. JSONB cả mảng bị ghi đè khi hai worker cùng chạm (điều kiện 5 của ADR-02).

> **`CANCEL_REQUESTED`:** endpoint `/jobs/:id/cancel` chỉ đặt state này; worker kiểm giữa các bước (cooperative cancel), rồi chuyển sang `COMPENSATING`. `COMPENSATION_FAILED` là đầu vào của `GET /admin/orphan-resources`: phân biệt "đã dọn xong" với "còn tài nguyên mồ côi, cần người xử lý". Đổi credential bị chặn khi có job active (dùng chính `idx_one_active_job_per_project`) — nếu không, compensation không có key để dọn.

#### `ProvisionedResource` — [NEW v4: sổ tài nguyên ghi trước, mỗi tài nguyên một hàng]

| Cột             | Kiểu         | Constraint                                     | Ghi chú                                                       |
| --------------- | ------------ | ---------------------------------------------- | ------------------------------------------------------------- |
| id              | UUID         | PK                                             |                                                               |
| job_id          | UUID         | FK → ProvisioningJob, NOT NULL                 |                                                               |
| project_id      | UUID         | FK → Project, NOT NULL, **KHÔNG CASCADE**      | Sổ phải sống lâu hơn project để dọn được                      |
| step            | VARCHAR(20)  | NOT NULL                                       | `'NETWORK'`, `'CLUSTER'`, `'DOMAINS'`, `'K8S_MANAGED'`        |
| kind            | VARCHAR(40)  | NOT NULL                                       | Danh sách đủ ở §4.2 `CreatedResource.kind`                    |
| idempotency_key | VARCHAR(120) | NOT NULL, UNIQUE                               | `{projectId}:{step}:{kind}:{name}` — ghi **trước** khi gọi cloud |
| provider_id     | VARCHAR(255) | NULLABLE                                       | `vpc-0abc…`, ARN, resource ID — điền sau khi API trả về       |
| provider        | ENUM         | NOT NULL                                       |                                                               |
| region          | VARCHAR(50)  | NOT NULL                                       |                                                               |
| status          | ENUM         | NOT NULL                                       | `'CREATING'` (đã ghi ý định, chưa biết cloud có tạo chưa), `'CREATED'` (API đã trả về id), `'READY'` (`waitReady()` xong, dùng được), `'DELETING'`, `'DELETED'`, `'ORPHAN_SUSPECTED'`. Máy trạng thái đầy đủ và hành vi khôi phục tại từng cạnh ở **§4.5** |
| created_at      | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                        |                                                               |
| updated_at      | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()                        |                                                               |

```sql
CREATE INDEX idx_provres_job ON ProvisionedResource (job_id, created_at);
CREATE INDEX idx_provres_project_status ON ProvisionedResource (project_id, status);
```

> **Quy trình ghi:** (1) INSERT `status = CREATING`; (2) adapter **tra cứu theo tag** `udp.project` + `udp.key` — nếu đã tồn tại (lần chạy trước đã tạo nhưng chết trước khi ghi id) thì dùng lại; (3) gọi API tạo; (4) UPDATE `provider_id`, `status = CREATED`. Hàng `CREATING` không có `provider_id` sau 15 phút được job quét đánh dấu `ORPHAN_SUSPECTED` và tra cứu lại theo tag. **`K8S_MANAGED`** là tài nguyên Kubernetes tạo ra (ELB/NLB của Service `LoadBalancer`, EBS/PD của PVC, ENI) — adapter không tạo trực tiếp nhưng phải ghi nhận khi phát hiện (job quét mỗi 10 phút) vì teardown VPC sẽ thất bại nếu chúng còn.

#### `AuditLog` — [NEW: vá B12 — append only, không cascade]

| Cột           | Kiểu         | Constraint                            | Ghi chú                                                              |
| ------------- | ------------ | ------------------------------------- | -------------------------------------------------------------------- |
| id            | UUID         | PK                                    |                                                                      |
| project_id    | UUID         | FK → Project, KHÔNG CASCADE, NULLABLE | NULL cho hành động ở mức hệ thống                                    |
| actor_user_id | UUID         | FK → User, NULLABLE                   | NULL khi `actor_type` là SYSTEM                                      |
| actor_type    | ENUM         | NOT NULL                              | `'USER'`, `'SYSTEM'`, `'SDK'`                                        |
| action        | VARCHAR(100) | NOT NULL                              | `flag.create`, `flag.update`, `flag.env.update`, `flag.rule.update` [v4.5], `domain.switch`, `credential.update`, `sdkkey.revoke`, **[v4.9]** `flag.activate`, `flag.archive`, `flag.restore`, `segment.create`, `segment.update`, `segment.delete`, `sdkkey.create`, `rollout.rollback`, `member.add` |
| target_type   | VARCHAR(50)  | NOT NULL                              | `'FeatureFlag'`, `'FlagEnvConfig'`, `'DomainConfig'`, `'CloudCredential'`…              |
| target_id     | VARCHAR(100) | NOT NULL                              |                                                                      |
| environment_id| UUID         | FK → Environment, NULLABLE            | Biết thay đổi xảy ra ở env nào                                       |
| before        | JSONB        | NULLABLE                              | Trạng thái trước — **đã redact** mọi trường secret                   |
| after         | JSONB        | NULLABLE                              | Trạng thái sau — **đã redact**                                       |
| ip_address    | INET         | NULLABLE                              |                                                                      |
| user_agent    | VARCHAR(255) | NULLABLE                              |                                                                      |
| occurred_at   | TIMESTAMPTZ  | NOT NULL, DEFAULT NOW()               | **[v4.x — Plan #61 61d-1]** Do **đồng hồ của máy writer** điền (Prisma `@default(now())`), trong khi bảng có nhiều writer — xem ghi chú "Ai điền các cột thời gian" ở đầu §2.2. Chấp nhận vì không quyết định nào đọc thứ tự của nhật ký |

```sql
CREATE INDEX idx_audit_project_time ON AuditLog (project_id, occurred_at DESC);
CREATE INDEX idx_audit_actor ON AuditLog (actor_user_id, occurred_at DESC);
CREATE INDEX idx_audit_target ON AuditLog (target_type, target_id, occurred_at DESC); -- "lịch sử của flag này"
```

> **Nhiều writer (v4):** `AuditLog` là append-only nên Service 1, 2, 3 đều INSERT trực tiếp trong transaction của chính mình (Postgres role của cả ba có `INSERT`, không có `UPDATE`/`DELETE`). v3 bắt S2 ghi qua API S1 — dual-write, xem §1.2.

> **[v4.5] Audit của Luồng 4 do Service 2 ghi**, trong bước thay đổi của `writeConfigChange` — cùng transaction với thay đổi và outbox (**I40**): `flag.create`, `flag.update` (before/after gồm key, description, lifecycleStatus, stickinessAttribute, defaultVariant), `flag.env.update`, `flag.rule.update` (rule không kèm `bucket_salt`). Người làm, IP và UA của NGƯỜI DÙNG do Service 1 chuyển qua header (§9). S2 ghi `actor_user_id`/`environment_id` dạng cột vô hướng: `connect` của Prisma đọc hàng cha trước, mà `udp_s2` không có quyền đọc `users` (42501 làm lùi cả thao tác flag). **[v4.9]** Cùng đường đó, Service 2 ghi thêm `segment.create`, `segment.update`, `segment.delete`, `sdkkey.create`, `sdkkey.revoke` và `flag.activate`/`flag.archive`/`flag.restore`; `before`/`after` của `flag.*` gồm cả `permanent` và `activatedAt`. View của segment trong audit KHÔNG mang danh sách `userIds` đầy đủ (chỉ `userIdCount` và `userIdsSha256` — audit là nơi đọc nhiều nhất, và I11 nói userId thô không được rời đường ghi), view của khoá không mang `key_hash`.

> **Vì sao bắt buộc:** UDP giữ credential cloud của người khác và có quyền thay đổi hạ tầng production của họ. Không có audit log thì khi xảy ra sự cố (rollback ngoài ý muốn, credential bị đổi, flag prod bị bật) sẽ **không thể trả lời ai đã làm gì** — và cũng không tự bảo vệ được chính nhóm phát triển. `DeploymentEvent` chỉ ghi vòng đời deploy, không phủ thay đổi cấu hình.

> **Redaction là bắt buộc, không phải tùy chọn:** một hàm `redact()` chung áp lên `before`/`after` với danh sách khóa cấm (`*secret*`, `*token*`, `*password*`, `*key*`, `serviceAccountJson`, `encrypted_payload`). Cùng hàm đó được dùng ở request logger và ở `last_error` của `ProvisioningJob`.

#### `DeploymentEvent` (Event Store — Append Only) — [v4: đủ cột để tính DORA]

| Cột                    | Kiểu         | Constraint                            | Ghi chú                                                                       |
| ---------------------- | ------------ | ------------------------------------- | ----------------------------------------------------------------------------- |
| id                     | UUID         | PK                                    |                                                                               |
| project_id             | UUID         | FK → Project, KHÔNG CASCADE, NOT NULL | Giữ lại kể cả khi project bị xóa                                              |
| environment_id         | UUID         | FK → Environment, KHÔNG CASCADE, NOT NULL | **[NEW v4]** DORA chỉ tính deploy vào production; v3 không có cột này nên không lọc được |
| deployment_id          | UUID         | NOT NULL                              | **[NEW v4]** Gom `DEPLOY_START` / `DEPLOY_SUCCESS` / `DEPLOY_FAILURE` của cùng một lần deploy. **[v4.2]** `ROLLBACK` của một rollout FLAG_LEVEL không thuộc lần deploy nào: Service 3 sinh `deployment_id` mới, `rollout_session_id` mới là khoá nối cho E5 và `metadata` mang `{ scope, flagKey, targetVariant, from, to, failReason }` |
| event_type             | ENUM         | NOT NULL                              | `'DEPLOY_START'`, `'DEPLOY_SUCCESS'`, `'DEPLOY_FAILURE'`, `'ROLLBACK'`, `'FLAG_CHANGE'` |
| workload_name          | VARCHAR(253) | NULLABLE                              | **[NEW v4]**                                                                  |
| pipeline_id            | VARCHAR(255) | NULLABLE                              | ID CI/CD pipeline — idempotency **bằng unique index**, không phải bằng SELECT rồi INSERT |
| image_tag              | VARCHAR(255) | NULLABLE                              |                                                                               |
| commit_sha             | VARCHAR(40)  | NULLABLE                              |                                                                               |
| commit_timestamp       | TIMESTAMPTZ  | NULLABLE                              | **[NEW v4]** Thời điểm commit (từ payload webhook: `head_commit.timestamp`) — **Lead Time for Changes** = `occurred_at(DEPLOY_SUCCESS prod) − commit_timestamp` |
| restores_deployment_id | UUID         | NULLABLE                              | **[NEW v4]** Với `ROLLBACK`: deployment bị coi là thất bại — cho **Change Failure Rate** và **Failed Deployment Recovery Time** |
| rollout_session_id     | UUID         | NULLABLE                              | **[NEW v4]** Nối với auto-rollback của C1                                     |
| triggered_by           | ENUM         | NOT NULL                              | `'WEBHOOK'`, `'MANUAL'`, `'ROLLBACK'`, `'AUTO'`                               |
| metadata               | JSONB        | NULLABLE                              |                                                                               |
| occurred_at            | TIMESTAMPTZ  | NOT NULL, DEFAULT `clock_timestamp()` | Dùng tính DORA metrics. **[v4.x — sửa trong Plan #61 61d-1]** DEFAULT do **database** cấp, không phải đồng hồ của writer: bảng này có HAI writer ở HAI tiến trình (Service 1 và `ROLLBACK` của Service 3), và hai quyết định đọc thứ tự của cột này — `latestDeployment` (QĐ-13: lượt vá image nền không được đè một lần rollback có chủ đích) và `currentIssuedAt` (QĐ-16/AC-10: chữ ký không được cũ hơn bản đang chạy). Đo 02/10/2026: Prisma Client sinh giá trị của `@default(now())` ở MÁY (lệch 13 ms so với `Date.now()`, 1 567 ms so với `now()` của database), nên thứ tự phụ thuộc đồng hồ từng tiến trình. Cùng nguyên tắc đã áp cho lease. `clock_timestamp()` chứ không `CURRENT_TIMESTAMP`: `CURRENT_TIMESTAMP` là `transaction_timestamp()` nên hai sự kiện ghi trong CÙNG transaction nhận CÙNG mốc (đã đo) và thứ tự lại thành bất định |

```sql
-- Idempotency webhook: điểm quyết định là INSERT ... ON CONFLICT DO NOTHING, không phải SELECT trước
CREATE UNIQUE INDEX idx_deploy_pipeline_once
ON DeploymentEvent (project_id, pipeline_id, event_type) WHERE pipeline_id IS NOT NULL;
CREATE INDEX idx_deploy_env_time ON DeploymentEvent (project_id, environment_id, occurred_at DESC);
CREATE INDEX idx_deploy_deployment ON DeploymentEvent (deployment_id);
-- [v4.11, Plan #36] Mỗi (deployment, environment, loại) MỘT sự kiện cho bốn loại deploy: job deploy
-- ghi bằng ON CONFLICT DO NOTHING, nên worker thứ hai (hết lease, khởi động lại) không ghi hai
-- lần SUCCESS. Có environment_id vì provisioning ghi một sự kiện mỗi environment cùng deployment_id
CREATE UNIQUE INDEX deployment_events_once_per_kind ON DeploymentEvent
  (deployment_id, environment_id, event_type)
  WHERE event_type IN ('DEPLOY_PENDING', 'DEPLOY_START', 'DEPLOY_SUCCESS', 'DEPLOY_FAILURE');
```

> **Append-only:** Bảng này chỉ INSERT, không bao giờ UPDATE hoặc DELETE. Đảm bảo lịch sử toàn vẹn cho DORA metrics.

> **Định nghĩa DORA dùng trong UDP (theo dora.dev, cập nhật 2023–2024):** *Deployment Frequency* = số `DEPLOY_SUCCESS` vào env production / ngày; *Lead Time for Changes* = median(`occurred_at` − `commit_timestamp`); *Change Failure Rate* = số deployment có `ROLLBACK.restores_deployment_id` trỏ tới hoặc `DEPLOY_FAILURE` trong 24 giờ / tổng deployment; *Failed Deployment Recovery Time* (tên mới của "MTTR") = median(`occurred_at(ROLLBACK)` − `occurred_at(DEPLOY_SUCCESS)` của deployment bị khôi phục); *Deployment Rework Rate* (chỉ số thứ 5, 2024) = số deployment là hotfix (metadata `rework = true` do CI đánh dấu) / tổng.
>
> **[v4.x — Plan #61 61d-1] Đồng hồ của năm chỉ số.** Bốn trong năm chỉ số giờ là phép đo MỘT đồng hồ: cả hai vế lấy từ
> `occurred_at` do database cấp (`clock_timestamp()`). Điều đó quan trọng nhất cho *Failed Deployment Recovery Time*, vì
> `ROLLBACK` do **Service 3** ghi còn `DEPLOY_SUCCESS` do **Service 1** ghi: trước bản sửa, hai vế đến từ hai tiến
> trình và hai đồng hồ, nên một lần khôi phục nhanh hơn độ lệch đồng hồ cho ra **thời gian khôi phục ÂM** mà không có
> chỗ nào kẹp lại (`deployment.dora.ts` tính hiệu rồi lấy median, không kẹp dưới 0). Chỉ số duy nhất còn trộn hai nguồn
> đồng hồ là *Lead Time for Changes*: vế phải `commit_timestamp` đến từ đồng hồ của **CI/Git provider**, nên nó vẫn là
> phép đo liên-đồng-hồ và vẫn có thể âm nếu đồng hồ của CI chạy nhanh. E10 phải được đọc với lưu ý đó.

### 2.3 Cascade Delete Policy

| Bảng               | Chính sách khi Project bị xóa       |
| ------------------ | ----------------------------------- |
| ProjectMember      | ON DELETE CASCADE                   |
| ProjectTeamGrant   | ON DELETE CASCADE — nhóm vẫn còn, nhóm không thuộc project |
| Invitation         | ON DELETE CASCADE (lời mời vào project) |
| Environment        | ON DELETE CASCADE                   |
| SdkKey             | CASCADE theo Environment            |
| CloudCredential    | ON DELETE CASCADE                   |
| DomainConfig       | ON DELETE CASCADE                   |
| ProvisioningJob    | ON DELETE CASCADE                   |
| FeatureFlag        | ON DELETE CASCADE                   |
| FlagVariant        | CASCADE theo FeatureFlag            |
| FlagEnvConfig      | CASCADE theo FeatureFlag            |
| FlagTargetingRule  | CASCADE theo FlagEnvConfig          |
| FlagEvaluationStat | CASCADE theo FeatureFlag            |
| FlagEvaluationStatDaily | CASCADE theo FeatureFlag       |
| Segment            | ON DELETE CASCADE                   |
| CapabilityBinding  | CASCADE theo DomainConfig           |
| CapabilityPreference | ON DELETE CASCADE                 |
| RolloutSession     | ON DELETE CASCADE                   |
| RolloutEvent       | CASCADE theo RolloutSession         |
| ConfigChangeLog    | CASCADE theo Environment            |
| DomainCatalog      | Không thuộc Project — RESTRICT khi còn `DomainConfig` tham chiếu (I29) |
| ProvisionedResource | KHÔNG CASCADE — sổ tài nguyên phải sống lâu hơn project |
| DeploymentEvent    | KHÔNG CASCADE — giữ vĩnh viễn       |
| AuditLog           | KHÔNG CASCADE — giữ vĩnh viễn       |
| WebhookTokenUse    | ON DELETE CASCADE — cửa sổ chống replay chỉ có nghĩa khi project còn sống, và hàng tự hết hạn theo `expires_at` nên không phải sổ cần giữ lâu hơn project |

> **Không hard-delete project [v4]:** `DELETE /projects/:id` chỉ đặt `status = 'DELETED'` và enqueue teardown. Ba bảng sổ dùng `ON DELETE RESTRICT` nên hàng `Project` **không bao giờ** xóa cứng được — đó là chủ đích chứ không phải giới hạn. Vì sao không `SET NULL`: nó biến "sống lâu hơn project" thành "sống mà không biết của ai", làm DORA mất khả năng nhóm theo project và AuditLog mất khả năng quy trách nhiệm; hơn nữa `SET NULL` là một UPDATE, trái với chính tính append-only mà hai bảng này tuyên bố. Xóa bản ghi DB trước khi teardown hạ tầng còn làm mất sổ `ProvisionedResource` — mất luôn khả năng dọn tài nguyên cloud. Ăn khớp ADR-05: sổ **là** trạng thái bền vững, và ta không xóa trạng thái bền vững.

### 2.4 Nguyên tắc thiết kế DB

| Nguyên tắc                          | Áp dụng                                             | Lý do                                                     |
| ----------------------------------- | --------------------------------------------------- | --------------------------------------------------------- |
| JSONB cho phần pluggable            | tool_config, condition, metric_snapshot, thresholds | Thêm tool/rule mới không cần migration schema             |
| Validate JSONB ở tầng app           | Zod schema theo (domain_type, tool) và rule_type    | DB không tự validate nội dung JSONB                       |
| Unique partial index                | is_active credential, rollout đang chạy, job đang chạy | Chống race condition giữa các request đồng thời        |
| Append-only Event Store             | DeploymentEvent, AuditLog                           | Lịch sử toàn vẹn cho DORA metrics và truy vết trách nhiệm |
| **Trigger cho toàn vẹn trong JSONB** [v4] | `flag_targeting_rules.serve`, và quyền sở hữu của `default_variant_id` — hai chiều của ORPHAN_RULE (§6.7) | Không đặt được FK vào JSONB, mà `serve.kind = 'distribution'` còn chứa **nhiều** variantId. FK riêng cũng chỉ cưỡng chế *tồn tại*, không cưỡng chế *quyền sở hữu*. Trigger ném SQLSTATE riêng theo chiều — `UDP01` cho chiều lưu, `UDP02` cho chiều xoá; tầng application đọc `err.meta.driverAdapterError.cause.code` rồi map sang `ORPHAN_RULE` (422) hoặc `VARIANT_IN_USE` (409, retryable). Thông báo của `RAISE` được trả thẳng làm `detail` **kể cả ở production** — đó là câu do ta viết, không phải message của driver, và mã khai `fixableBy: "user"` nên phải nói rõ variant NÀO sai. Hàm trích variantId **phải ném khi không hiểu hình dạng** — trả mảng rỗng là im lặng cho qua. **[v4.3]** Cùng trigger kiểm thêm thứ tự `weights` (`variantId` tăng dần nghiêm ngặt, `COLLATE "C"`, mã `UDP04`) — SAU phép kiểm orphan, và chỉ khi INSERT hoặc `serve` thật sự đổi; UDP01 vẫn chạy ở mọi lần ghi. `UDP04` là lỗi của writer, không vào `ERROR_CATALOG` (cùng tiền lệ `UDP03`), xem §7.6 |
| **Constraint trigger hoãn tới COMMIT** [v4] | Chặn xóa variant còn được `serve` tham chiếu | Xóa một FeatureFlag cascade **cả** variant lẫn rule theo hai nhánh, và nhánh variant chạy trước. Trigger thường sẽ chặn nhầm mọi lần xóa flag; `DEFERRABLE INITIALLY DEFERRED` dời kiểm tra tới lúc cả hai nhánh đã xong. Đổi lại: lỗi hiện lúc COMMIT chứ không tại lệnh DELETE |
| Soft-delete Project [v4]            | `status = DELETED` rồi teardown — **không có bước xóa cứng** | Ba bảng sổ dùng RESTRICT nên hàng Project không xóa được. Giữ audit trail, và giữ luôn `project_id` để còn quy được trách nhiệm (§2.3) |
| domain_status độc lập               | DomainConfig.domain_status                          | Partial failure khi đổi nhiều domain                      |
| RolloutSession tách RolloutEvent    | session có id riêng                                 | FE cần rolloutId để URL, query, polling                   |
| **Environment là ranh giới cô lập** | Environment ↔ namespace, SdkKey, FlagEnvConfig, RolloutSession | Cấu hình `dev` không bao giờ rò sang `prod`     |
| **Variant thay vì giá trị thô**     | FlagVariant ← `FlagTargetingRule.serve` (JSONB) và `default_variant_id` (FK thật) | Đúng chuẩn OpenFeature; cho phép gắn nhãn metrics theo nhánh |
| **Một writer cho mỗi bảng**         | Bảng phân vai ở §1.2; RolloutEvent tách intent/thực thi | Loại bỏ race giữa 3 service                            |
| **Optimistic lock có phạm vi hẹp**  | FlagEnvConfig.updated_at, RolloutSession.version    | Sửa flag ở dev không chặn người đang sửa prod             |
| **Sổ tài nguyên cho mọi job**       | Bảng `ProvisionedResource`, ghi **trước** lời gọi cloud | Compensation được sau khi process chết giữa chừng, và không mất dấu tài nguyên khi API thành công nhưng process chết trước lúc ghi sổ |
| **Redact trước khi ghi**            | AuditLog, ProvisioningJob.last_error, request log   | Không bao giờ để secret lọt vào bảng đọc được             |
| **Quota trong mọi adapter call**    | Project.resource_quota                              | Bug của platform không được phép tiêu tiền của developer   |
| **`TIMESTAMPTZ` mọi nơi** [v4]      | Toàn bộ cột thời gian (`@db.Timestamptz` trong Prisma) | DORA và audit xuyên múi giờ; `TIMESTAMP` không timezone là nguồn lỗi kinh điển |
| **UUID v7 cho bảng append-heavy** [v4] | AuditLog, DeploymentEvent, RolloutEvent, ProvisionedResource sinh id ở app bằng UUIDv7 | UUID v4 chèn ngẫu nhiên vào B-tree; v7 tăng theo thời gian, index locality tốt |
| **Cưỡng chế writer bằng role** [v4] | Ba Postgres role `udp_s1/s2/s3`, GRANT theo bảng, column-level GRANT cho `RolloutSession` và `Environment.config_version`; **[v4.3]** bốn quyền hẹp của kill-switch (`flag_targeting_rules.serve`, `environments.config_version`/`config_hash`, INSERT `config_change_log`, `flag_env_configs.updated_at`) và SELECT cột thứ sáu `rollout_sessions.flag_env_config_id` cho `udp_s2` (§1.2) | Quy tắc "một writer" được database cưỡng chế, có test I22, không chỉ code review |
| **Sổ ghi trước, xác nhận sau** [v4] | ProvisionedResource `CREATING → CREATED`            | Không có cửa sổ "cloud đã tạo nhưng sổ chưa biết"          |
| **Enum cho tập đóng, bảng danh mục cho tập mở** [v4] | Tập đóng do UDP sở hữu (`DomainTier`, `CloudAuthKind`, `CloudProvider`, mọi trạng thái máy) là Prisma `enum` (Postgres ENUM); thêm giá trị bằng migration `ALTER TYPE ... ADD VALUE` | v3 lẫn VARCHAR và ENUM; thống nhất để type-safe ở tầng app |

---

## 3. Backend Module Structure

### 3.1 Service 1 — udp-core-backend (Modular Monolith)

```
src/
├── core/
│   ├── orchestrator/           ← Điều phối luồng nghiệp vụ end-to-end
│   ├── app-deps.ts             ← [v4.4] phụ thuộc RA NGOÀI tiến trình (nguồn metrics, Service 2) — createApp(deps), test thay được
│   ├── metrics-source.ts       ← [v4.11] provider cho probe pha 1 theo nguồn của binding metrics.query; Prometheus trong cluster vẫn PROMETHEUS_URL (§16)
│   ├── clients/
│   │   └── flag-service.client.ts ← [v4.4] POST /internal/rollouts/:id/track — SUCCESS | LIMIT | REJECTED | UNAVAILABLE;
│   │                                  [v4.5] bốn lời gọi GHI flag kèm người làm/IP/UA: 404/409/422 ⇒ tới Portal nguyên vẹn,
│   │                                  5xx/mạng ⇒ 503, còn lại (400/401/403) ⇒ lỗi hợp đồng giữa hai service, 500
│   ├── http/
│   │   ├── middlewares/
│   │   │   ├── auth.middleware.ts        ← verify httpOnly cookie + JWT
│   │   │   ├── csrf.middleware.ts        ← verify X-CSRF-Token (HMAC của session, §12)
│   │   │   ├── platform-role.middleware.ts  ← check user.platform_role cho admin routes
│   │   │   ├── project-role.middleware.ts   ← check ProjectMember.project_role theo ma trận quyền
│   │   │   ├── (xác thực /internal ở @udp/http)  ← [v4] xác thực S3 gọi /internal/* bằng SA token + TokenReview (§12) [v4.12, Plan #67: `requireInternalIdentity` (token chiếu + TokenReview, mount trong app.ts) + `requireInternalCaller` (bí mật) - không có tệp internal-auth.middleware.ts] [Plan #66: S2 không gọi S1; /internal chỉ phục vụ ở cổng nội bộ, NetworkPolicy chỉ mở cho pod S3]
│   │   │   ├── idempotency.middleware.ts    ← [v4] header Idempotency-Key cho POST tạo tài nguyên (§9)
│   │   │   ├── problem-details.ts           ← [v4] lỗi chuẩn RFC 9457 application/problem+json
│   │   │   └── request-logger.ts        ← sanitize credential fields khỏi log
│   │   └── routes/                      ← route tĩnh (/flags/stale, [v4.9] /flags/bulk-archive, /domains/catalog) đăng ký TRƯỚC route động
│   ├── jobs/                   ← pg-boss ≥ 12 workers (provision, domain apply, teardown)
│   │   ├── boss.ts                      ← khởi tạo pg-boss (schema pgboss, DATABASE_URL_DIRECT, heartbeat)
│   │   ├── provision.job.ts             ← state machine, resume-able, lease + fencing (ADR-02)
│   │   ├── compensation.job.ts          ← dọn ProvisionedResource theo thứ tự ngược
│   │   ├── teardown.job.ts
│   │   ├── domain-apply.job.ts          ← theo bậc của đồ thị capability, rebind consumer (§8.2)
│   │   ├── project-ttl.job.ts           ← cron: cảnh báo; chỉ teardown khi expiry_action = TEARDOWN (§4.4)
│   │   ├── orphan-scan.job.ts           ← [v4] quét theo tag udp.*; ghi hàng có step=K8S_MANAGED cho tài nguyên do K8s sinh, và đặt status=ORPHAN_SUSPECTED cho thứ không xóa được
│   │   └── pgboss-reconcile.job.ts      ← đối soát pgboss.job ↔ ProvisioningJob (ADR-02 đk 4)
│   ├── egress/                 ← [v4] egress guard chống SSRF: resolve DNS rồi chặn private/link-local, allowlist scheme (§12 T11)
│   └── config/                 ← Env config, constants
│
├── modules/
│   ├── auth/
│   │   ├── auth.controller.ts
│   │   ├── auth.service.ts     ← login, register, logout, refresh (rotation + reuse detection), me
│   │   └── auth.types.ts
│   │
│   ├── project/
│   │   ├── project.controller.ts
│   │   ├── project.service.ts
│   │   ├── project.repository.ts
│   │   └── project.types.ts
│   │
│   ├── credential/
│   │   ├── credential.service.ts
│   │   ├── credential.repository.ts
│   │   ├── credential.crypto.ts        ← envelope encryption AES-256-GCM có AAD (§4.3)
│   │   ├── credential.federation.ts    ← [v4] AssumeRole / WIF / Azure federated → credential ngắn hạn
│   │   ├── credential.preflight.ts     ← kiểm tra quyền theo từng cloud, trả confidence exact|heuristic
│   │   └── credential.types.ts
│   │
│   ├── cluster-access/         ← [v4 — ADR-06] cách control plane vào cluster của tenant
│   │   ├── cluster-access.interface.ts ← ClusterAccess { getClient(), proxyService(), mode }
│   │   ├── direct.access.ts            ← token cloud ngắn hạn → TokenRequest → bound SA token 1h
│   │   ├── agent.access.ts             ← gRPC stream tới udp-agent trong cluster
│   │   ├── token-issuer.ts             ← cache token, xin lại trước hạn; KHÔNG ghi xuống DB/đĩa (I24)
│   │   └── cluster-access.controller.ts ← POST /internal/clusters/:id/token cho Service 3
│   │   [v4.11, Plan #39] cluster/cluster-access-cache.ts — truy cập cluster nhớ theo hạn token quản trị;
│   │   internal/metrics.controller.ts — /internal/environments/:envId/metrics[-source] cho Service 3 (D-P30)
│   │
│   ├── environment/
│   │   ├── environment.service.ts      ← tạo dev/staging/prod mặc định; gọi S2 backfill khi tạo env mới
│   │   ├── environment.controller.ts   ← [v4.9] route của environment VÀ của SDK key (§9)
│   │   ├── sdk-key.service.ts          ← [v4.9] sinh token + hash Ở ĐÂY, hiển thị plaintext ĐÚNG MỘT LẦN, thu hồi qua S2
│   │   └── environment.repository.ts
│   │
│   ├── segment/                        ← [v4.9] CRUD segment: kiểm sở hữu project, quyền theo §2.2,
│   │                                      segment.routes.ts là đường ghi DUY NHẤT sang /internal/segments của S2
│   │
│   ├── member/
│   │   ├── member.controller.ts        ← mời, đổi role, chuyển OWNER
│   │   └── member.service.ts
│   │
│   ├── audit/
│   │   ├── audit.service.ts            ← ghi AuditLog, redact(); [v4.5] vỏ của `auditEntry` dùng chung (@udp/http) — audit flag do S2 ghi (I40)
│   │   └── audit.repository.ts
│   │
│   ├── domain-config/
│   │   ├── domain-config.controller.ts
│   │   ├── domain-config.service.ts    ← optimistic lock domain_set_version
│   │   ├── domain-config.repository.ts
│   │   ├── domain-config.diff.ts       ← tính toán enable/disable/switch/reconfig + consumer cần rebind
│   │   ├── capability-binding.repository.ts ← [v4] persist CapabilityBinding, CapabilityPreference
│   │   └── domain-config.types.ts
│   │
│   ├── cloud-adapter/
│   │   ├── cloud-adapter.registry.ts   ← auto-discovery: readdir thư mục con + import() động lúc khởi động
│   │   ├── cloud-adapter.interface.ts
│   │   ├── runner/
│   │   │   ├── resource-step.ts        ← [v4 — ADR-07] ResourceStep { kind, lookup, create, waitReady, delete }
│   │   │   ├── cloud-adapter.runner.ts ← chạy step theo thứ tự, ghi ProvisionedResource TRƯỚC create()
│   │   │   └── ledger.ts
│   │   ├── aws/
│   │   │   ├── aws.cloud-adapter.ts
│   │   │   ├── steps/                  ← vpc, subnets, igw, nat, route-tables, sg, iam-roles, cluster, oidc, nodegroup, addons, controlplane-sa
│   │   │   └── aws.preflight.ts        ← SimulatePrincipalPolicy (exact) hoặc heuristic
│   │   ├── gcp/
│   │   │   ├── gcp.cloud-adapter.ts
│   │   │   ├── steps/                  ← network, subnet, router+nat, firewall, sa, cluster, nodepool, controlplane-sa
│   │   │   └── gcp.preflight.ts        ← testIamPermissions (exact)
│   │   └── azure/
│   │       ├── azure.cloud-adapter.ts
│   │       ├── steps/                  ← vnet, subnet, nsg, nat, identity, aks, nodepool, controlplane-sa
│   │       └── azure.preflight.ts      ← Permissions list + match wildcard (heuristic)
│   │
│   ├── domain-adapter/
│   │   ├── domain-adapter.registry.ts  ← auto-discovery (§5.3): readdir + import() động; thêm adapter = thêm thư mục, 0 file ngoài (I28, E1)
│   │   ├── domain-catalog.sync.ts      ← [v4.12] lúc khởi động KIỂM registry ⊆ domain_catalog (assertRegistryCoveredByCatalog); bảng do syncDomainCatalog của @udp/db ghi (§2.2)
│   │   ├── domain-adapter.interface.ts ← scope cluster|namespace, deploy/configure/upgrade/detectDrift/onDependencyChanged/teardown
│   │   ├── base/
│   │   │   ├── helm.adapter.ts         ← [v4] HelmBasedAdapter: helm upgrade --install + chờ CRD + tạo CR
│   │   │   └── saas.adapter.ts         ← [v4] SaaSAdapter: không deploy gì vào cluster (Datadog, Snyk, GHCR…)
│   │   ├── capability/
│   │   │   ├── capability.types.ts     ← provides (exclusive, version) / requires (anyOf) / recommends (§5.3)
│   │   │   ├── capability.resolver.ts  ← duyệt đồ thị, topological sort, tính consumer cần rebind
│   │   │   ├── capability.validator.ts ← trả về lỗi + gợi ý khắc phục + suggestedAction cho Portal
│   │   │   └── capability.oracle.ts    ← [v4] brute-force độc lập dùng cho E8 (property-based + mutation)
│   │   ├── cicd/            ← github-actions, gitlab-ci, jenkins, circleci, tekton, drone
│   │   ├── container-registry/ ← ecr, gar, acr, dockerhub, ghcr, harbor
│   │   ├── infra/           ← crossplane, ack, config-connector, azure-service-operator (operator trong cluster); terraform, pulumi (bước trong CI)
│   │   ├── gitops/          ← argocd, fluxcd
│   │   ├── monitoring/      ← prometheus-grafana, victoria-metrics, grafana-cloud, datadog, new-relic, dynatrace
│   │   ├── logging/         ← loki, elk, opensearch, splunk, datadog-logs
│   │   ├── tracing/         ← jaeger, tempo, zipkin
│   │   ├── service-mesh/    ← istio, linkerd, consul-connect, kuma
│   │   ├── ingress/         ← [v4] nginx-ingress, traefik — cung cấp ingress.traffic-split
│   │   ├── secrets/         ← vault, sealed-secrets, external-secrets, aws-sm, gcp-sm, azure-kv (qua CSI hoặc ESO)
│   │   ├── security/        ← trivy, snyk, aqua, falco, checkov, zap, grype
│   │   ├── policy/          ← gatekeeper, kyverno
│   │   ├── database/        ← cloudnativepg, mongodb-operator, mysql-operator, redis-operator, k8ssandra, minio
│   │   ├── progressive-delivery/ ← flagger, argo-rollouts, spinnaker
│   │   ├── cost/            ← opencost, kubecost
│   │   └── artifact-registry/ ← artifactory, nexus, github-packages
│   │
│   ├── flag/                    ← [v4.5] Luồng 4: kiểm SỞ HỮU (project, flag, env) → QUYỀN theo env → XÁC NHẬN, rồi nhờ S2 ghi
│   │   ├── flag.controller.ts   ← gắn dưới /projects/:id; đọc = VIEWER, ghi = DEVELOPER; service nâng lên MAINTAINER khi chạm production
│   │   ├── flag.service.ts      ← 428 CONFIRMATION_REQUIRED: BẬT ở production, đổi vòng đời/stickiness flag đang bật ở production
│   │   ├── flag.repository.ts   ← CHỈ ĐỌC bảng flag (§1.2); bucket_salt không bao giờ ra Portal
│   │   └── flag.types.ts        ← body ghép từ @udp/shared-types/flag-api — cùng hợp đồng với biên trong của S2
│   │
│   ├── rollout/                 ← [v4.4] Luồng 5: FLAG_LEVEL/CANARY — lát cắt S3 thi hành được
│   │   ├── rollout.controller.ts ← gắn dưới /projects/:id; tạo và override = MAINTAINER (§2.2), đọc = VIEWER, /probe = DEVELOPER
│   │   ├── rollout.service.ts   ← kiểm cấu hình → probe pha 1 (workload) → INSERT kèm lease khai sinh → track (S2) → bù trừ nếu hỏng
│   │   ├── rollout.repository.ts ← INSERT intent CÓ ĐIỀU KIỆN + audit + pg_notify trong một transaction
│   │   ├── rollout.view.ts      ← hàng DB → RolloutDetailResponse (§9): epoch ms của S3 → ISO
│   │   └── rollout.types.ts
│   │
│   ├── deployment/
│   │   ├── deployment.controller.ts
│   │   ├── deployment.service.ts ← apply workload manifest (Deployment/Rollout) theo ADR-01; GitOps mode ghi vào repo
│   │   ├── dora.service.ts       ← [v4] 5 chỉ số DORA từ DeploymentEvent
│   │   └── deployment.repository.ts
│   │
│   ├── admin/
│   │   ├── admin.controller.ts  ← user list, project list, credentials, jobs, orphan resources, system health
│   │   └── admin.service.ts
│   │
│   ├── webhook/
│   │   ├── webhook.controller.ts
│   │   ├── webhook.verifier.ts   ← ủy quyền verify chữ ký cho CI/CD adapter (§8.3)
│   │   └── webhook.service.ts    ← INSERT ... ON CONFLICT DO NOTHING làm điểm idempotency
│   │
│   └── event-store/
│       ├── event-store.service.ts
│       └── event-store.repository.ts
│
└── shared/
    ├── types/
    ├── errors/
    └── utils/

packages/                        ← dùng chung giữa ba service
├── config/                      ← hằng số + schema env (entry chính fail-fast); subpath thuần `/constants`, `/env-schema`, `/domains`, `/build-toolchain`, `/helm-charts`
├── adapter-core/                ← [v4.10] hợp đồng CloudAdapter/DomainAdapter, runner, bộ test hợp đồng (KHÔNG phụ thuộc `@udp/db`)
├── cloud-adapters/              ← [Plan #26] Cloud Adapter thật cho AWS, GCP, Azure (§4.2)
├── golden-path/                 ← [v4.11, Plan #48] mẫu dự án Node/Python, bộ sinh cây tệp, bộ quét repo (§11)
├── design-lint/                 ← cổng đối chiếu thiết kế ↔ schema, route, package, workflow (chỉ test, không runtime)
├── shared-types/                ← AdapterResult, Capability*, ResolutionDetails, ProblemDetails; [v4.5] flag-api — body ghi flag dùng chung S1/S2
├── http/                        ← Problem Details, errorHandler, redact(); [v4.5] auditEntry, RelayedProblemError, ConfirmationRequiredError; **[v4.12, Plan #63]** subpath thuần `./errors`, `./flagger-gate` — không nạp env, cho script và test mà CI chạy ngoài service
├── flag-evaluator/              ← [v4.6] lõi đánh giá §6.5 (prepareSnapshot, evaluate, toOfrep/fromOfrep) + hash, phân phối, định dạng snapshot — SDK và S2 dùng chung (I26); [v4.7] `changefeed` (applyChange, applyDelta, hashVerdict, parseSdk*) và `etagOf` — S2 và provider dùng chung (I15c)
├── flag-snapshot/               ← [v4.3] snapshot hình dạng dây + config_hash + delta outbox — S2 và kill-switch của S3 dùng chung (I15c)
├── metrics-provider/            ← [v4] MetricsProvider + prometheus/datadog/victoria — S1 dùng để probe(), S3 dùng để decide()
├── cluster-access/              ← [v4] client K8s + service proxy dùng chung S1/S3
├── test-support/                ← [v4.4] CHỈ devDependency: dựng service thật bằng tiến trình con, cổng rảnh, fixture flag — test của S1 và S3; [v4.7] cả S2 và provider: `start/stop/restart` cùng cổng, fixture SDK key, bộ sinh I26; subpath không kéo `.env`
├── db/                          ← Prisma schema, migrations, GRANT theo role; [v4.8] `@udp/db/seed-constants` (hằng seed thuần — Prometheus, sample-app, E5 đọc chung)
├── openfeature-provider/        ← [v4.7] @udp/openfeature-provider: provider SERVER (local, SSE), hook tự gắn, middleware (subpath /metrics); web dùng OFREP provider chuẩn; [v4.8] đóng gói tarball (esbuild), subpath `./testing` chỉ trong monorepo
└── experiments/                 ← [v4.8] harness phép đo §14 (E3, E4, E5, E14) và I34 — kết quả ghi `docs/measurements/raw/` kèm hash nguồn
```

**[v4.8] Ngoài `packages/`:** `apps/sample-app` — ứng dụng khách mẫu, hiện thực tham chiếu của Golden Path (§11) và bệ đo của E5/E14/I34 (chaos §13.4, cổng 3010/3011); `docs/measurements/` — kết quả đo (`raw/*.json`, mỗi file kèm commit, hash nguồn, máy, hình học mạng), `E5-preregistration.md` (đóng băng TRƯỚC lần chạy E5 đầu), `kiem-chung-con-no.md` (phép đo cần hạ tầng chưa có — lệnh, tiền đề, dấu hiệu đạt).

**Nguyên tắc giao tiếp giữa module:**

- Module A KHÔNG import trực tiếp code nội bộ của Module B
- Module A chỉ gọi qua interface mà Module B export ra
- Core Orchestrator là nơi duy nhất biết thứ tự gọi các module

### 3.2 Service 2 — udp-feature-flag-service

```
src/
├── modules/                    ← [v4.1] nghiệp vụ, tách khỏi mặt tiền HTTP (internal/, sdk/) — cùng khuôn Service 1
│   ├── flag/                   ← CRUD FeatureFlag + FlagVariant (chặn xóa variant còn tham chiếu); [v4.5] rời ACTIVE/đổi stickiness khi còn rollout ⇒ 409
│   ├── env-config/             ← FlagEnvConfig: bật/tắt và default variant theo env; backfill khi có env mới
│   ├── rollout/                ← [v4.3] gắn/gỡ nhãn `ff` (is_tracked) qua writeConfigChange: track theo session (S1), untrack theo env-config (S3); trần 3 flag dưới khoá environment
│   ├── rule/
│   │   ├── rule.validator.ts   ← variantId thuộc flag? tổng weight = 100 000? condition đúng schema?
│   │   └── regex-safety.ts     ← [v4.6] phân tích ReDoS thật (recheck) cho pattern `regex` — [v4.9] đường ghi rule VÀ segment, 422
│   ├── segment/                ← [v4.9] bảng Segment: CRUD dưới khoá environment; mỗi lần ghi ⇒ outbox cho MỌI environment của project
│   ├── sdk-key/                ← [v4.9] nhận hash từ S1 (không bao giờ thấy plaintext), trần khoá sống mỗi env, thu hồi ⇒ outbox `sdkkey.revoked`
│   └── stats/                  ← [v4.9] telemetry `/sdk/stats`: stats.aggregator (gộp in-memory), stats.flusher (UPSERT lô 15s),
│                                  stats.ingest, stats.repository, stats.rollup.job, stale.classifier, archive-guard
├── evaluation/
│   ├── (evaluator)             ← [v4.6] lõi ở package @udp/flag-evaluator — MỘT hàm cho SDK, OFREP và Tester (I26)
│   ├── prepared-cache.ts       ← [v4.6] snapshot đã dựng cho đánh giá, nhớ theo đối tượng ConfigEntry (WeakMap)
│   ├── (hash, distribution)    ← [v4.6] ở package @udp/flag-evaluator cùng lõi — MurmurHash3, bucket 0–99 999, salt theo rule
│   └── (snapshot-builder)      ← [v4.3] chuyển sang package @udp/flag-snapshot — kill-switch của S3 tính config_hash bằng CÙNG đoạn code
├── ofrep/                      ← [v4 — ADR-03] OpenFeature Remote Evaluation Protocol cho CLIENT key
│   ├── ofrep.controller.ts     ← POST /ofrep/v1/evaluate/flags, /flags/{key}; [v4.6] mount TRƯỚC parser 1 MB, parser 16 KB riêng, lỗi theo hình openapi
│   ├── cors.ts                 ← [v4.6] CORS CHỈ cho /ofrep (Allow-Origin *, không credential), preflight 204 ngay
│   └── result-cache.ts         ← [v4.6] LRU có trần theo (env, configVersion, ngữ nghĩa evaluator, hash(context))
├── auth/
│   ├── sdk-key.guard.ts        ← xác thực Bearer sdk key (hoặc ?key= cho CLIENT + SSE), resolve environment
│   ├── internal-auth.guard.ts  ← [v4] S1/S3 gọi /internal/*: SA token + TokenReview [v4.12, Plan #67: có - `requireInternalIdentity` của @udp/http mount trong app.ts, tệp này chỉ tái xuất `requireInternalCaller` (bí mật); Plan #66: lớp mạng có - cổng nội bộ, NetworkPolicy chỉ mở cho pod S1/S3], kiểm ruleId thuộc session đang lease;
│   │                              [v4.5] auditContextOf: route ghi flag BẮT BUỘC X-Udp-Actor-Id, IP/UA người dùng qua header
│   └── rate-limit.ts           ← SERVER: theo key (config; mở stream là limiter riêng); CLIENT: theo (key, IP); số stream/IP; [v4.6] /ofrep: theo IP TRƯỚC (key, IP)
├── sdk/
│   ├── index.ts                ← [v4.1] nơi ráp phía sdk: sse.manager + đăng ký nghe change-events
│   ├── sdk.controller.ts       ← GET /sdk/config, GET /sdk/stream, POST /sdk/stats
│   ├── sse.manager.ts          ← kết nối SSE theo (envId, keyType, sdkKeyId); heartbeat 20s; kiểm khoá trước mỗi lần đẩy, đóng stream khi key bị thu hồi
│   ├── sse.protocol.ts         ← [v4.1] định dạng event, con trỏ since/Last-Event-ID, header chống proxy đệm
│   ├── config-body.ts          ← [v4.1] body DUY NHẤT cho /sdk/config và event snapshot
│   └── config-version.ts       ← ETag trên dây = config_version; (envId, keyType) là khóa CACHE
├── changefeed/                 ← ADR-05: ba tầng có tự kiểm, con trỏ config_version
│   ├── change-feed.interface.ts     ← trừu tượng hóa để thay bằng Redis Streams nếu cần
│   ├── change-events.ts             ← [v4.1] watcher phát delta/snapshot cho sdk/ — changefeed KHÔNG import sdk
│   ├── version.watcher.ts           ← TẦNG 1: poll config_version + config_hash mỗi 500ms
│   ├── snapshot.cache.ts            ← cache theo (envId, keyType) + ETag, chống bão snapshot
│   ├── outbox.poller.ts             ← TẦNG 2: WHERE config_version > $last ORDER BY config_version; hổng ⇒ snapshot
│   ├── (outbox writer)              ← [v4.1] nằm ở `@udp/db` (`writeWithOutbox`) vì S3 cũng là writer: khóa Environment ĐẦU TIÊN, ghi ConfigChangeLog CUỐI CÙNG, NOTIFY trong transaction
│   ├── checksum.verifier.ts         ← so config_hash mỗi 60s, quyết định rơi tầng
│   ├── circuit-breaker.ts           ← 3 lần fallback liên tiếp ⇒ tắt tầng 2 trong 5 phút
│   ├── notify.accelerator.ts        ← TẦNG 3: LISTEN bằng role udp_s2 qua kết nối session riêng — chỉ đánh thức watcher; [v4.3] vỏ mỏng trên `createListenAccelerator` của @udp/db (S3 dùng chung cho kênh rollout_intent)
│   ├── prune.job.ts                 ← dọn dòng cũ hơn 7 ngày qua hàm udp_prune_config_change_log; [v4.9] dựng trên core/batch-job.ts
│   └── rehash.ts                    ← [v4.6] đặt lại mốc config_hash sau migration đổi định dạng snapshot; lệnh: `src/scripts/rehash-config.ts` (`pnpm --filter @udp/flag-service rehash`)
├── internal/                   ← Internal endpoints cho Core Backend và Service 3 gọi (If-Match version cho PATCH rules) [Plan #66: chỉ phục vụ ở FLAG_SERVICE_INTERNAL_PORT];
│                                  [v4.9] thêm segment.controller.ts, sdk-key.controller.ts, stats.controller.ts
├── core/audit.ts               ← [v4.5] recordAudit(tx, …) — hàng audit trong transaction của thay đổi (I40)
├── core/batch-job.ts           ← [v4.9] lõi job định kỳ theo lô dùng chung (dọn outbox, rollup stats)
└── cache/                      ← In-memory cache theo (projectId, environmentId)
```

### 3.3 Service 3 — udp-progressive-delivery-controller

```
src/
├── reconciler/
│   ├── reconciler.ts           ← Vòng quét mỗi 5s (LOOP_INTERVAL_MS); mỗi session tự quyết theo analysis_interval_seconds của nó (§7.1); [v4.4] PENDING: cổng probe pha 2 (`labelGate`) trước bậc đầu, cùng nhịp analysis
│   ├── fence.ts                ← [v4.2] Fence: mất lease ⇒ mọi side effect sau đó ném, không chạy
│   ├── lease.ts                ← claim / renew / release qua FOR UPDATE SKIP LOCKED; renew thất bại ⇒ hủy tick (ADR-05)
│   ├── intent-processor.ts     ← đọc RolloutEvent.is_intent = true, thực thi rồi đánh dấu; [v4.4] rollout chưa áp bậc nào: RESUME về PENDING, PROMOTE bỏ qua, ROLLBACK = huỷ không PATCH (§7.6)
│   └── decision.ts             ← decide(): baseline, z-test, minErrors, streak, hasData (§7.4)
├── strategies/
│   ├── strategy.ts             ← [v4.2] RolloutStrategy { nextPercent, isComplete } + registry; chiến lược không có trong registry ⇒ HOLD
│   ├── canary/                 ← tăng % dần theo step_percent — chiến lược DUY NHẤT có auto-rollback
│   ├── attribute-split/        ← chia theo thuộc tính; chỉ manual promote/rollback (§7.2)
│   └── blue-green/             ← 100% một lần; chỉ manual promote/rollback
├── executors/                  ← ADR-01: mỗi scope một executor, không chồng lấn
│   ├── flag-level.executor.ts  ← PATCH /internal/rules/:id với If-Match: version (C1); rollback về baseline_percentage; untrack
│   ├── kill-switch.ts          ← [v4.3] §7.6: ghi thẳng serve qua writeWithOutbox khi S2 chết; ghi session TRONG cùng transaction
│   ├── service-level-udp.ts    ← Rollout CR pause vô hạn + promote từng bậc sau khi đọc status.currentStepIndex
│   └── service-level-tool.ts   ← read-only mirror status của Flagger/Argo Rollouts; promote/abort do người dùng bấm
├── traffic/
│   ├── istio/                  ← Apply Istio VirtualService (chỉ khi udp-driven không có Argo)
│   ├── argo-rollouts/          ← Patch đúng như kubectl-argo-rollouts: promote, promote --full, abort, retry
│   └── flagger/                ← Đọc Canary status; webhook gate confirm-traffic-increase cho udp-driven qua Flagger
├── cluster-access/             ← [v4 — ADR-06] client dùng @udp/cluster-access, token từ POST /internal/clusters/:id/token của S1
├── metrics/                    ← [v4.11, D-P30] provider.ts: một provider mỗi (environment, metricBase), đo qua Service 1 (remote.ts); truy vấn mẫu (OTel semconv, nhãn ff="<flagKey>=<variant>" §6.6) nằm ở packages/metrics-provider/src/query-templates.ts [v4.2]
├── intent/listener.ts          ← [v4.3] LISTEN rollout_intent (DATABASE_URL_S3_DIRECT) ⇒ reconciler.wake(sessionId)
├── tracking/                   ← [v4.3] gỡ nhãn ff: ngay khi session đóng, và lưới quét theo config (untrackSweepMs)
└── rollout-session/            ← Đọc RolloutSession + ghi RolloutEvent (is_intent = false), last_decision, updateIfVersion
```

> **[v4.2] Trạng thái hiện thực (12/09/2026).** Đã dựng và có test: `reconciler/` (fence, lease, decision, intent-processor, reconciler), `strategies/canary/`, `executors/flag-level.executor.ts`, `metrics/` trên package `@udp/metrics-provider` (Prometheus thật + provider giả cho test), `rollout-session/` (SQL thô cho mọi lệnh ghi session — xem bên dưới), cùng `/healthz`, `/readyz`, `/metrics` và chốt `current_user = udp_s3` lúc boot. Test tích hợp dựng **Service 2 thật** trên cổng ngẫu nhiên và nối database bằng chính `udp_s3`, nên I6, I7, I16, I17, I22, I23, I27 và nhánh DEPENDENCY_DOWN của §7.6 được kiểm trên GRANT và fencing thật, không trên mock. `metric_queries.metricBase` (§7.4 "Override") đã có: một provider cho mỗi tên metric, tên được kiểm bằng `PROMETHEUS_METRIC_NAME` ở cả biên ghi lẫn nơi ghép PromQL. Bốn điều QA ba vòng tìm ra và đã sửa trước khi đóng plan: hàng claim xong mà không đọc được (thresholds có khoá lạ) thì ghi lý do rồi NHẢ lease thay vì bị claim lại mỗi 60 giây trong im lặng; số session xử lý đồng thời bị chặn theo pool (`ROLLOUT_POOL_HEADROOM`); gia hạn lease NÉM thì thử lại sớm và chỉ coi là mất khi quá thời gian sống của lease; intent không thi hành được vì cấu hình được đánh dấu đã xử lý kèm lý do, không chặn expiry và phân tích mãi. **[v4.3]** Đã dựng thêm: kill-switch **I30 phần (a)**, kênh `LISTEN rollout_intent` (intent được xử lý trong ~0,5 giây thay vì chờ vòng quét), một semaphore theo tiến trình cho cả vòng quét lẫn `wake()`, và gỡ nhãn `ff` khi rollout kết thúc (ngay lúc đóng session, cộng lưới quét theo config sống sót cả khi hàng session đã bị xoá). Chưa dựng: `attribute-split/`, `blue-green/` (FLAG_LEVEL chỉ có đường tay và chưa có endpoint đổi default variant — S3 HOLD với lý do rõ), `service-level-*`, `traffic/`, `cluster-access/` (ADR-06). **[v4.4]** Đã dựng thêm: probe pha 2 trong `start()` — bậc đầu chỉ áp khi đã thấy LƯU LƯỢNG mang nhãn `ff` của flag; chưa thấy thì HOLD theo nhịp `analysis_interval` (không mỗi 5 giây), gọi lại `track` chỉ khi flag chưa được gắn nhãn, và quá `labelWaitSeconds` (900) thì đóng FAILED/EXPIRED không PATCH. Phía Service 1, module rollout của Luồng 5 đã có (§3.1, §8.5): tạo FLAG_LEVEL/CANARY, `probe` pha 1, intent + `NOTIFY`, đọc theo hình §9.
>
> **Hai điều đo được khi dựng, ghi lại để không ai làm ngược:** (1) Prisma `update()` trên `rollout_sessions` **luôn** bị 42501 dưới `udp_s3`, vì `@updatedAt` tự thêm `SET updated_at` mà cột đó thuộc Service 1 — mọi lệnh ghi session của S3 là SQL thô với danh sách SET tường minh, và `updated_at` của session **không đổi** khi S3 ghi (Portal đọc `last_decision.at` hoặc `last_step_at`). (2) Mọi mốc của lease (claim, renew, hết hạn) dùng `now()` của **database**, vì nhiều replica chỉ có một đồng hồ chung là đồng hồ đó; mọi mốc của nhịp phân tích (dwell, analysis, cửa sổ) dùng đồng hồ JS tiêm vào reconciler và `last_step_at` ghi bằng tham số JS để cùng đồng hồ — service ghi lệch giữa hai đồng hồ lúc boot.

---

## 4. Cloud Adapter Interface

### 4.1 Shared Types

```typescript
type CloudProvider = "aws" | "gcp" | "azure";
type CredentialMode = "BYOC" | "MANAGED";

interface ResolvedCredential {
  provider: CloudProvider;
  mode: CredentialMode;
  /**
   * Credential NGẮN HẠN đã sẵn sàng dùng với SDK cloud. Với họ FEDERATED (§4.3)
   * đây là kết quả của AssumeRole / WIF / federated token exchange, sống ≤ 1 giờ;
   * với họ STATIC là bản giải mã của khóa dài hạn.
   * KHÔNG BAO GIỜ được serialize: toJSON() và util.inspect trả về "[REDACTED]".
   */
  payload: RuntimeCloudCredential;
  /** Thời điểm bản này hết hạn (token cloud) hoặc phải bị hủy (mặc định 15 phút với STATIC) */
  expiresAt: Date;
  /**
   * [v4] Secret được giữ trong Buffer, không phải string: string trong V8 bất biến và
   * chỉ biến mất khi GC, nên "xóa khỏi bộ nhớ" bằng string là không thực hiện được.
   * dispose() gọi buffer.fill(0). Đây là giới hạn được ghi nhận ở §16.
   */
  dispose(): void;
}

/** Trần tài nguyên của project — mọi adapter phải tự kiểm tra trước khi gọi SDK cloud */
interface ResourceQuota {
  maxNodes: number;
  maxNodeSize: "small" | "medium" | "large";
  maxDatabases: number;
  maxStorageGb: number;
  maxLoadBalancers: number;   // [v4] LB là nguồn chi phí ẩn lớn thứ hai sau NAT
}

type AdapterOperationStatus =
  | "SUCCESS"
  | "FAILED"
  | "IN_PROGRESS"
  | "NOT_FOUND";

interface AdapterResult<T = unknown> {
  status: AdapterOperationStatus;
  message?: string;
  data?: T;
  durationMs?: number; // đo thời gian thực thi cho case study
}

interface ProvisionClusterParams {
  projectId: string;
  clusterName: string;
  nodeSize: "small" | "medium" | "large";
  nodeCount: number;
  quota: ResourceQuota; // adapter PHẢI reject nếu vượt trần
  /** [v4.10] Vùng đích. Trước đây thiếu, nên không phép kiểm nào chốt được `CreatedResource.region` */
  region: string;
  /** Idempotency: cùng key ⇒ adapter trả về tài nguyên đã tạo, không tạo mới */
  idempotencyKey: string;
  /** Tag/label gắn vào mọi tài nguyên để truy vết và dọn dẹp */
  tags: Record<string, string>; // [v4.10] BỐN khoá bắt buộc: udp.project, udp.key, udp.owner, udp.managed="true"; cộng udp.ttl CHỈ khi project có expires_at (§4.5)
  /** [v4 — ADR-06] Địa chỉ egress của UDP để giới hạn API endpoint public */
  controlPlaneCidrs: string[];
}

interface ClusterInfo {
  clusterId: string;
  clusterName: string;
  apiEndpoint: string;
  caData: string;                              // [v4] CA của API server, lưu trong Project.cluster_access
  status: "PROVISIONING" | "READY" | "ERROR" | "DELETING";
  /** [v4] Ba SA có ClusterRole rời nhau (§12.2) — không phải một */
  controlPlaneServiceAccounts?: {
    workload: string;   // "udp-system/udp-workload"  — Service 1
    traffic: string;    // "udp-system/udp-traffic"   — Service 3
    tooling: string;    // "udp-system/udp-tooling"   — domain adapter
  };
}

interface ProvisionNetworkParams {
  projectId: string;
  networkName: string;
  cidrBlock: string;
  /**
   * [v4.10] Năm trường dưới đây trước v4.10 KHÔNG có, nên sáu `kind` của bước NETWORK
   * (vpc, subnet, internet-gateway, nat-gateway, elastic-ip, route-table) — chính những
   * kind mà lưới khôi phục K1..K10 chạy trên — không có đường nhận tag, không có trần
   * quota, và không có `idempotencyKey`. Tức quy tắc 1 của §4.5 không hiện thực được ở
   * đúng bước đầu tiên của mọi lần provision.
   */
  region: string;
  quota: ResourceQuota;
  idempotencyKey: string;
  tags: Record<string, string>;
  controlPlaneCidrs: string[];
}

interface NetworkInfo {
  networkId: string;
  networkName: string;
  cidrBlock: string;
}
```

### 4.2 CloudAdapter Interface

```typescript
interface CloudAdapter {
  readonly providerId: "aws" | "gcp" | "azure";

  validateCredential(
    credential: ResolvedCredential,
  ): Promise<AdapterResult<{ valid: boolean; reason?: string }>>;

  /**
   * [vá B13] Kiểm tra credential có ĐỦ QUYỀN để provision hay không, trả về đúng
   * danh sách quyền còn thiếu. Chạy trước khi enqueue provisioning job — fail sớm
   * ở giây thứ 2 thay vì fail ở phút thứ 12 với nửa hạ tầng đã tạo.
   * [v4] Ba cloud KHÔNG kiểm tra được cùng một cách — xem PreflightReport.confidence.
   */
  preflightPermissions(
    credential: ResolvedCredential,
  ): Promise<AdapterResult<PreflightReport>>;

  /**
   * [vá B14] Ước tính chi phí trước khi tạo, hiển thị ở bước Preview.
   * [v4] BẮT BUỘC liệt kê control plane, NAT gateway, load balancer — ba mục hay bị bỏ sót nhất.
   */
  estimateCost(
    params: ProvisionClusterParams,
  ): Promise<AdapterResult<CostEstimate>>;

  /**
   * [v4 — ADR-07] Adapter không tự chạy vòng lặp tạo tài nguyên. Nó KHAI BÁO danh sách
   * ResourceStep có thứ tự; CloudAdapterRunner (dùng chung) chạy các step, ghi
   * ProvisionedResource TRƯỚC mỗi create(), và chạy delete() theo thứ tự ngược khi compensation.
   */
  networkSteps(params: ProvisionNetworkParams): ResourceStep[];
  clusterSteps(params: ProvisionClusterParams, network: NetworkInfo): ResourceStep[];

  getClusterStatus(
    credential: ResolvedCredential,
    clusterId: string,
  ): Promise<AdapterResult<ClusterInfo>>;

  /**
   * [v4 — ADR-06] Lấy token cloud ngắn hạn để nói chuyện với API server
   * (EKS: STS presigned token; GKE: OAuth access token; AKS: AAD token cho AKS).
   * Control plane dùng token này để gọi TokenRequest lấy bound SA token của
   * đúng một trong ba SA ở §12.2, tùy bên gọi (workload / traffic / tooling).
   */
  getKubeAuthToken(
    credential: ResolvedCredential,
    cluster: ClusterInfo,
  ): Promise<AdapterResult<{ token: string; expiresAt: Date }>>;

  /**
   * [v4] Liệt kê tài nguyên mang tag udp.project trong tài khoản — dùng cho resume
   * (tìm lại tài nguyên đã tạo nhưng chưa ghi id), orphan scan, và phát hiện K8S_MANAGED.
   */
  listTaggedResources(
    credential: ResolvedCredential,
    projectId: string,
  ): Promise<AdapterResult<CreatedResource[]>>;

  /**
   * [v4 — ADR-08] Dựng lại TOÀN BỘ sổ `ProvisionedResource` của một project chỉ từ
   * tag trên tài nguyên trong tài khoản cloud, không đọc gì từ database.
   *
   * Đây không phải tiện ích vận hành mà là **mệnh đề trung tâm của C3 ở dạng chạy được**:
   * nếu hàm này đúng thì sổ của UDP là cache dựng lại được, không phải nguồn sự thật.
   * Tag `udp.key` = {projectId}:{step}:{kind}:{name} chứa sẵn khóa của hàng trong sổ,
   * nên mọi cột đều suy ra được — trừ `job_id` (job nào đã tạo), là dữ liệu lịch sử
   * không ảnh hưởng tính đúng đắn.
   *
   * [v4.10] **Tag một mình KHÔNG đủ, và đó là hệ quả trực tiếp của quy tắc 2 ở §4.5.**
   *
   * Một `kind` mà API không cho gắn tag lúc tạo (quy tắc 2 cho phép, và bắt adapter khai
   * `lookupBy: "deterministic-name"`) sẽ KHÔNG xuất hiện trong `listTaggedResources()` —
   * nó không mang tag nào. Nên câu "dựng lại toàn bộ sổ chỉ từ tag" đúng với phần lớn
   * tài nguyên nhưng bỏ sót đúng những `kind` đó, và bỏ sót một cách IM LẶNG: hàm vẫn trả
   * `SUCCESS` với một sổ thiếu.
   *
   * Vì vậy `rebuildLedgerFromCloud` dùng HAI đường, cùng cấu trúc với `lookup`: quét tag
   * cho `kind` gắn được tag, và dò theo TÊN TẤT ĐỊNH cho `kind` còn lại. Hai đường độc
   * lập nên hỏng một vẫn còn một, y như câu trả lời cho điểm crash K8.
   *
   * Dùng ở ba chỗ: khôi phục sau sự cố database, tiếp quản project mà ai đó đã tạo tay,
   * và điểm crash K10 của §4.5 — ô đối chứng trực tiếp với state file ở E15.
   *
   * [v4.10] **Quét tag THẤT BẠI không phải là "cloud rỗng".** Lỗi mạng, hết quyền, hay
   * phân trang dở phải trả `status: "FAILED"`, và runner **không** reconcile. Coi một lần
   * quét lỗi là "không có gì trên cloud" sẽ tạo lại TOÀN BỘ hạ tầng của khách — một lỗi
   * tiêu tiền thật trong tài khoản người khác, và nó không lộ ra ở bất kỳ test nào chỉ
   * kiểm đường thành công.
   */
  rebuildLedgerFromCloud(
    credential: ResolvedCredential,
    projectId: string,
  ): Promise<AdapterResult<{ rows: ProvisionedResourceRow[]; unmatched: CreatedResource[] }>>;

  /**
   * Teardown theo đúng những gì ĐÃ TẠO (ProvisionedResource), theo thứ tự ngược,
   * idempotent với tài nguyên đã biến mất (NOT_FOUND = thành công).
   * [v4] Trước khi xóa network PHẢI xóa tài nguyên K8S_MANAGED (Service LoadBalancer, PVC)
   * và chờ ELB/ENI/EBS biến mất — nếu không DeleteVpc thất bại vĩnh viễn và tiếp tục tính tiền.
   */
  teardown(
    credential: ResolvedCredential,
    resources: CreatedResource[],
  ): Promise<AdapterResult<{ deleted: string[]; failed: string[] }>>;
}

/**
 * [v4.10] Kết quả tra cứu — BA trạng thái, không phải `CreatedResource | null`.
 *
 * `null` không phân biệt được "thật sự không có" với "không tra được". Với tagging API
 * nhất quán cuối (`tag:GetResources` của AWS), một tag vừa gắn có thể chưa thấy trong
 * vài giây; runner đọc `null` sẽ `create()` lần hai và **tạo trùng** — đúng chế độ hỏng
 * mà điểm crash K3 sinh ra để chặn. Hai kind `cluster`/`nodegroup` tra qua EKS API
 * (`ListClusters`/`ListNodegroups` + `Describe*`, tag nằm ngay trong đáp án) nên không
 * có cửa sổ lan truyền đó; `indeterminate` của chúng đến từ throttling/lỗi tạm thời của
 * lời gọi liệt kê. Kind `elastic-ip` tra thêm qua `DescribeAddresses` của EC2 (tag nằm
 * ngay trong đáp án, lọc theo `udp.key`/`udp.project`, khử trùng với kết quả tagging
 * API theo id) vì chỉ mục tagging không phải nguồn tin cậy duy nhất cho EIP; các kind
 * EC2 còn lại vẫn qua tagging API. §4.5 quy tắc 3 đã phát biểu sự phân biệt này bằng
 * văn xuôi cho `lookupById`, nhưng kiểu dữ liệu không biểu diễn được nó.
 *
 * Runner **bị cấm** gọi `create()` khi kết quả là `indeterminate`.
 */
type LookupOutcome =
  | { kind: "found"; resource: CreatedResource }
  | { kind: "absent" }
  | { kind: "indeterminate"; reason: string };

/** [v4 — ADR-07] Một bước tạo tài nguyên; runner chung điều phối và ghi sổ */
interface ResourceStep {
  kind: CreatedResourceKind;
  name: string;                                  // "vpc", "subnet-a", "nodegroup-default"
  idempotencyKey: string;                        // {projectId}:{step}:{kind}:{name}
  /**
   * Đường tra cứu CHÍNH: theo tag `udp.key`. Chạy TRƯỚC mọi `create()` (ADR-08 quy tắc 2).
   * Với API không cho gắn tag lúc tạo, adapter tra theo tên tất định — khai ở `lookupBy`.
   */
  lookup(cred: ResolvedCredential): Promise<LookupOutcome>;
  /**
   * [v4 — §4.5 quy tắc 3] Đường tra cứu DỰ PHÒNG khi khách đã xóa tag nhưng sổ còn id.
   * Hai đường độc lập nên hỏng một vẫn còn một; đây là câu trả lời cho điểm crash K8.
   * `absent` nghĩa là tài nguyên **thật sự không còn**, không phải "không tra được" —
   * [v4.10] sự phân biệt đó nay nằm trong KIỂU (`LookupOutcome`) chứ không chỉ trong câu này.
   */
  lookupById(cred: ResolvedCredential, providerId: string): Promise<LookupOutcome>;
  /** Adapter khai mình dùng đường nào; contract test kiểm đúng đường đó hoạt động */
  readonly lookupBy: "tag" | "deterministic-name";
  /**
   * [v4.10] Khoá của `prior` là `ResourceStep.name` của một step ĐỨNG TRƯỚC trong cùng
   * danh sách — đây là cách `clusterSteps(params, network)` nối hai bước, nên nó là hợp
   * đồng, không phải chi tiết cài đặt. Bộ test hợp đồng khẳng định mọi khoá `prior` mà
   * adapter đọc đều là `name` của một step trước nó.
   */
  create(cred: ResolvedCredential, prior: Record<string, CreatedResource>): Promise<CreatedResource>;
  waitReady(cred: ResolvedCredential, r: CreatedResource): Promise<void>;   // poll có timeout
  delete(cred: ResolvedCredential, r: CreatedResource): Promise<void>;      // NOT_FOUND = ok
}

interface PreflightReport {
  ok: boolean;
  /** [v4] exact: có API mô phỏng (AWS SimulatePrincipalPolicy, GCP testIamPermissions);
   *  heuristic: Azure chỉ liệt kê action có wildcard, UDP tự match phía client */
  confidence: "exact" | "heuristic";
  missingPermissions: string[]; // vd: ["eks:CreateCluster", "ec2:CreateVpc"]
  quotaWarnings: string[];      // vd: ["Số Elastic IP còn lại: 1/5"]
  docUrl: string;               // link tới trust policy / IAM policy mẫu của UDP
}

interface CostEstimate {
  monthlyUsd: number;
  breakdown: { item: string; monthlyUsd: number }[];  // phải có "control-plane", "nat-gateway", "load-balancer"
  isEstimate: boolean;
  pricingAsOf: string;          // [v4] ngày của bảng giá tĩnh
}

/**
 * [v4.10] Một hàng của sổ `ProvisionedResource` ở dạng DTO thuần.
 *
 * Trước v4.10 kiểu này được DÙNG ở `rebuildLedgerFromCloud` mà chưa từng được định nghĩa
 * ở đâu trong tài liệu — tức kiểu trả về của hàm mang mệnh đề trung tâm của C3 là một cái
 * tên trống.
 *
 * Khớp từng cột của bảng (§2.2) với hai ngoại lệ, cả hai có lý lẽ:
 *  - KHÔNG có `jobId`: ADR-08 nói mọi cột suy ra được từ tag **trừ** `job_id`. Cột đó là
 *    NOT NULL với khoá ngoại Restrict, nên K10 (mất sạch sổ) phải tách hai biến thể —
 *    K10a nối lại job cũ, K10b tạo một job tổng hợp có đánh dấu tường minh, để lịch sử
 *    mất MỘT CÁCH NHÌN THẤY ĐƯỢC thay vì bị bịa.
 *  - KHÔNG có `managedByK8s`: trong sổ tính chất đó là `step = 'K8S_MANAGED'`.
 */
interface ProvisionedResourceRow {
  projectId: string;
  step: "NETWORK" | "CLUSTER" | "DOMAINS" | "K8S_MANAGED";
  kind: CreatedResourceKind;
  idempotencyKey: string;
  providerId: string | null;
  provider: CloudProvider;
  region: string;
  status:
    | "CREATING"
    | "CREATED"
    | "READY"
    | "DELETING"
    | "DELETED"
    | "ORPHAN_SUSPECTED";
}

/** [v4] Danh sách kind ĐỦ — v3 chỉ có 6 loại và thiếu đúng những thứ hay rò tiền nhất */
type CreatedResourceKind =
  // network
  | "vpc" | "subnet" | "internet-gateway" | "nat-gateway" | "elastic-ip" | "route-table"
  | "security-group" | "firewall-rule" | "cloud-router" | "nsg"
  // identity
  | "iam-role" | "iam-policy" | "oidc-provider" | "service-account" | "managed-identity"
  // cluster
  | "cluster" | "nodegroup" | "addon" | "controlplane-sa"
  // do Kubernetes tạo ra — adapter không tạo trực tiếp nhưng PHẢI dọn
  | "k8s-loadbalancer" | "k8s-volume" | "k8s-eni";

interface CreatedResource {
  kind: CreatedResourceKind;
  id: string;
  provider: CloudProvider;
  region: string;
  createdAt: string;
  /**
   * [v4.10] Tag ĐỌC LẠI TỪ CLOUD — không phải tag ta định gắn.
   *
   * Trước v4.10 trường này không có, trong khi `listTaggedResources()` trả
   * `CreatedResource[]` và là ĐẦU VÀO DUY NHẤT của `rebuildLedgerFromCloud`, mà hàm đó
   * phải đọc `udp.key` của từng tài nguyên để dựng lại hàng sổ (ADR-08). Không có tag
   * thì mệnh đề trung tâm của C3 không hiện thực được, và cũng không lọc được tài nguyên
   * của project khác hay tài nguyên khách tự tạo trong cùng tài khoản.
   *
   * BẮT BUỘC, không optional: một `CreatedResource` không mang tag là một tài nguyên mà
   * `lookup()` không tra lại được, tức đúng chế độ hỏng K3.
   */
  tags: Readonly<Record<string, string>>;
  /**
   * Tài nguyên do Kubernetes sinh (ELB/ENI/EBS), phát hiện qua tag `kubernetes.io/cluster/*`.
   *
   * [v4.10] Đây là kết quả PHÁT HIỆN từ cloud. Trong SỔ, tính chất này được biểu diễn
   * bằng `step = 'K8S_MANAGED'` (§2.2) chứ không bằng một cột boolean — bảng
   * `provisioned_resources` không có cột nào như vậy, và §4.5 bước 1 nói "ghi vào sổ với
   * managedByK8s = true" là một câu không hiện thực được nếu không thêm migration.
   */
  managedByK8s?: boolean;
}
```

**Nguyên tắc thiết kế:**

- Input: `ResolvedCredential` đã sẵn sàng — Credential Manager lo việc mã hóa/giải mã hoặc đổi token
- Output: `AdapterResult<T>` chuẩn hóa — không để lỗi gốc của SDK rò ra ngoài interface
- `nodeSize: "small"|"medium"|"large"` — adapter tự map: AWS → `t3.large`, GCP → `e2-standard-2`, Azure → `Standard_D2s_v3` (v4 nâng cỡ tối thiểu lên 8 GB vì Istio + Prometheus + Argo Rollouts không vừa 4 GB — §15)
- Idempotent: mỗi `ResourceStep` có `lookup()` theo tag trước khi `create()`; API không có idempotency token (EC2 `CreateVpc`) vẫn an toàn nhờ sổ ghi trước + lookup
- **Mọi tài nguyên tạo ra phải được gắn tag** `udp.project` / `udp.owner` / `udp.ttl` / `udp.key` — `listTaggedResources()` là lưới an toàn khi sổ hỏng, và là nguồn của `orphan-scan.job`
- **Thứ tự teardown cố định:** K8S_MANAGED (Service LoadBalancer, PVC) → chờ ELB/ENI/EBS biến mất → addon → nodegroup → cluster → oidc/iam → nat → subnet/route → vpc
- **Không adapter nào được ghi log payload credential**; `ResolvedCredential` đã tự bảo vệ nhưng adapter vẫn phải tránh log toàn bộ đối tượng lỗi từ SDK (một số SDK nhét credential vào `error.config`)

```
BYOC:    credential = AssumeRole / WIF / federated vào tài khoản của developer (mặc định), hoặc khóa tĩnh đã decrypt
MANAGED: credential = identity mặc định của platform (IRSA / workload identity của chính UDP)
→ Cùng 1 CloudAdapter interface, chỉ khác nguồn credentials
```

### 4.3 Credential Manager — Envelope Encryption và Federation [vá B13; v4: federated là mặc định]

```mermaid
flowchart LR
    subgraph WRITE["Ghi credential"]
        A1["Developer chọn họ credential trên Portal:\nFEDERATED (khuyến nghị) hoặc STATIC"]
        A2["Sinh DEK ngẫu nhiên 256-bit\ncho riêng project này"]
        A3["AES-256-GCM encrypt payload bằng DEK\nAAD = credentialId | projectId | dek_version\n→ ciphertext + nonce + authTag"]
        A4["Bọc DEK bằng KEK\nKMS hoặc env var\n→ encrypted_dek + kek_version"]
        A5["Lưu DB\nKhông chỗ nào có plaintext"]
        A1 --> A2 --> A3 --> A4 --> A5
    end

    subgraph READ["Đọc credential"]
        B1["Job cần credential"]
        B2["Mở khóa DEK bằng KEK\ntheo kek_version"]
        B3["Giải mã payload\nxác thực authTag + AAD"]
        B4["FEDERATED: đổi lấy token cloud 1 giờ\nSTATIC: dùng trực tiếp, sống tối đa 15 phút"]
        B5["dispose(): Buffer.fill(0)\nsau khi job kết thúc"]
        B1 --> B2 --> B3 --> B4 --> B5
    end
```

| Khía cạnh | Thiết kế |
| --------- | -------- |
| Thuật toán | AES-256-GCM (có xác thực — phát hiện ciphertext bị sửa), nonce 96-bit **sinh mới mỗi lần ghi**, **AAD = `credentialId \| projectId \| dek_version`** [v4.10 — trước đây là `kek_version`, xem dòng Rotation] — không có AAD, ciphertext hợp lệ của bản ghi A có thể bị hoán đổi sang bản ghi B mà GCM không phát hiện |
| DEK | Một Data Encryption Key **riêng cho mỗi project**. Lộ một DEK không làm lộ project khác. `dek_version` cho phép xoay DEK (re-encrypt payload của một project) [v4] |
| KEK | Lấy từ AWS KMS / GCP KMS / Azure Key Vault ở môi trường thật; từ biến môi trường `UDP_KEK` ở môi trường lab. `kek_version` cho phép **rotate KEK mà không cần giải mã lại toàn bộ dữ liệu** — chỉ bọc lại DEK |
| Rotation | Job `rotate-kek` đọc từng bản ghi, unwrap DEK bằng KEK cũ, wrap bằng KEK mới, tăng `kek_version`. Chạy được trong lúc hệ thống đang phục vụ |
| Vòng đời plaintext | Chỉ tồn tại trong RAM của worker đang chạy job, dưới dạng `Buffer`, tối đa 15 phút với STATIC (`ResolvedCredential.expiresAt`), không ghi ra đĩa, không vào log, không vào error message trả về FE. **Giới hạn thật:** `Buffer.fill(0)` xóa được, nhưng bất kỳ `toString()` trung gian nào đều để lại bản sao cho GC — adapter bị cấm chuyển secret sang string (lint rule) [v4] |
| So sánh không giải mã | `fingerprint` = SHA-256 của định danh public (roleArn / accessKeyId / serviceAccountEmail / clientId) — dùng để trả lời "credential này có phải cái tôi đã nhập lần trước không" mà không cần mở khóa |
| Ghi vết | Mọi thao tác tạo/đổi/xóa credential ghi `AuditLog` với `before`/`after` **chỉ chứa fingerprint và metadata**, không chứa giá trị |

**[v4.10] `encrypted_dek` là một blob TỰ CHỨA, và đó là hệ quả của dòng KEK:**

Có **hai** lớp GCM trong một hàng — payload dưới DEK, và DEK dưới KEK — nên cần hai
nonce và hai tag, trong khi bảng chỉ có **một** cột `nonce` và **một** cột `auth_tag`.
Hai cột đó thuộc lớp **payload**; nonce và tag của lớp DEK nằm BÊN TRONG `encrypted_dek`
theo dạng `base64(nonce‖tag‖ciphertext)`.

Đây không phải một lựa chọn tùy ý mà là điều kiện để dòng KEK đúng: nếu hai lớp dùng
chung hai cột thì mỗi lần bọc lại DEK buộc phải ghi lại cột `nonce`, và tuyên bố
"`encrypted_payload` và `nonce` không đổi một byte khi xoay KEK" vỡ ngay. Cũng không cần
migration: blob tự chứa nằm gọn trong cột `encrypted_dek` đã có.

**[v4.10] Vì sao AAD dùng `dek_version` chứ không phải `kek_version`:**

Hai dòng ngay trên bất đồng với nhau. Dòng KEK tuyên bố xoay KEK "không cần giải mã lại
toàn bộ dữ liệu — chỉ bọc lại DEK", còn dòng Rotation tăng `kek_version`. Nếu AAD chứa
`kek_version` thì việc tăng nó **đổi AAD**, nên `auth_tag` của payload cũ không còn khớp:
sau lần xoay KEK đầu tiên, **mọi credential của mọi tenant không giải mã được**. Lỗi này
chỉ lộ ra ở production, vào đúng lúc người ta đang xoay khoá vì nghi khoá bị lộ.

Đổi sang `dek_version` giữ nguyên tuyên bố của dòng KEK — `encrypted_payload` và `nonce`
không đổi một byte khi xoay KEK — và **thêm** được một tính chất mà `kek_version` không
có: chống phát lại một payload cũ sau khi DEK đã được xoay. Chống hoán đổi ciphertext giữa
hai hàng vẫn do `credentialId | projectId` lo, không phải do trường thứ ba.

Không cần migration: cột `dek_version INTEGER NOT NULL DEFAULT 1` đã có trong bảng.

Guard tương ứng ở `env.ts`: **mọi** `v` trong `[1, UDP_KEK_VERSION]` đều phải có biến
`UDP_KEK_V<v>`. Guard yếu hơn — chỉ đòi biến của version hiện tại — làm một hệ thống đặt
`UDP_KEK_VERSION = 2` mà thiếu `UDP_KEK_V1` khởi động xanh rồi mất mọi hàng còn
`kek_version = 1`, đúng hạng lỗi mà cả mục này sinh ra để chặn.

**Federation — UDP không giữ bí mật dài hạn của khách [v4]:**

| Cloud | Cơ chế | Khách làm gì (Portal hiển thị sẵn, có nút copy) | UDP làm gì lúc chạy |
| ----- | ------ | ----------------------------------------------- | -------------------- |
| AWS | **Cross-account IAM role + ExternalId** (khuyến nghị chính thức của AWS cho bên thứ ba) | Tạo role với trust policy tin `arn:aws:iam::<UDP-account>:role/udp-controlplane` và điều kiện `sts:ExternalId = <externalId theo project>`; gắn policy tối thiểu (dưới) | `sts:AssumeRole` → credential 1 giờ; thu hồi = khách xóa trust policy |
| GCP | **Workload Identity Federation** | Tạo pool + provider tin OIDC issuer của UDP (`https://udp.example/oidc`, hoặc SA của UDP nếu chạy trên GKE); cấp `roles/iam.workloadIdentityUser` cho SA của khách | Đổi ID token của UDP lấy access token của SA khách (1 giờ) |
| Azure | **Federated identity credential** trên app registration của khách | Tạo app registration, thêm federated credential tin issuer của UDP với subject `project:<id>`; gán role trên **resource group do khách tạo trước** | Đổi ID token lấy AAD token (1 giờ) |
| Dự phòng | Khóa tĩnh (`aws-key`, `gcp-key`, `azure-secret`) | Nhập khóa | Dùng trực tiếp; Portal hiển thị cảnh báo thường trực "credential dài hạn" và đề nghị chuyển sang federation |

> **Vì sao Azure yêu cầu khách tạo resource group trước:** v3 nói "Contributor giới hạn trong một Resource Group do UDP tạo" — vòng luẩn quẩn, vì để tạo RG thì UDP đã phải có quyền ở mức subscription. v4: khách tạo RG, cấp quyền trên RG đó, UDP không bao giờ có quyền subscription.

**Quyền tối thiểu khuyến nghị cho BYOC** — hiển thị ngay trên Portal ở bước nhập credential, kèm nút copy:

| Cloud | Phạm vi tối thiểu |
| ----- | ----------------- |
| AWS | Policy tùy chỉnh giới hạn `eks:*`, `ec2:*Vpc*`, `ec2:*Subnet*`, `ec2:*SecurityGroup*`, `ec2:*NatGateway*`, `ec2:*Address*`, `ec2:*RouteTable*`, `ec2:*InternetGateway*`, `iam:CreateRole` / `iam:PassRole` / `iam:CreateOpenIDConnectProvider` **có điều kiện `aws:RequestTag/udp.project`**, `tag:GetResources`, cộng ba quyền phụ của preflight: `iam:SimulatePrincipalPolicy` (điều kiện của đường `exact`) và `ec2:DescribeAccountAttributes` + `ec2:DescribeAddresses` tường minh (điều kiện của cảnh báo quota Elastic IP; `ec2:*Address*` không phủ `DescribeAccountAttributes`). Ba quyền phụ nằm trong policy mẫu Portal hiển thị nhưng không nằm trong danh sách quyền tối thiểu để provision mà preflight chấm |
| GCP | Service Account với `container.admin`, `compute.networkAdmin`, `compute.securityAdmin`, `iam.serviceAccountUser`, `resourcemanager.projects.get`, giới hạn trong đúng 1 GCP project |
| Azure | Role `Contributor` **trên đúng một Resource Group do khách tạo**, cộng `Microsoft.Authorization/*/read` để preflight liệt kê được quyền |

**`preflightPermissions()` — ba cloud, ba cách, không giả vờ đồng nhất [v4]:**

| Cloud | Cách kiểm | `confidence` | Lưu ý |
| ----- | --------- | ------------ | ----- |
| AWS | `iam:SimulatePrincipalPolicy` với `ContextEntries` cho `aws:RequestTag/udp.project` | `exact` nếu credential có quyền gọi API mô phỏng; nếu không, `heuristic` bằng cách gọi các API `Describe*`/`DryRun` | API mô phỏng **yêu cầu chính credential đó** có `iam:SimulatePrincipalPolicy` — phải nằm trong policy mẫu. Cảnh báo quota Elastic IP cần thêm `ec2:DescribeAccountAttributes` + `ec2:DescribeAddresses`: thiếu hai quyền này thì phần quota hạ thành một cảnh báo nêu tên quyền thiếu, báo cáo quyền thiếu vẫn được trả (lỗi mạng hay credential sai vẫn là lỗi cứng) |
| GCP | `projects.testIamPermissions` với danh sách permission cần | `exact` | Không cần quyền đặc biệt để gọi |
| Azure | `Permissions - List For Resource Group` trả về action có wildcard; UDP match từng action cần với wildcard phía client | `heuristic` | Azure không có simulator; deny assignments có thể không được phản ánh |

### 4.4 Bảo vệ chi phí [vá B14; v4: TTL không được tự xóa tài sản của khách]

Trong mô hình BYOC, một lỗi lập trình của UDP tiêu tiền thật trong tài khoản của developer. Bốn lớp bảo vệ:

| Lớp | Cơ chế | Chặn được gì |
| --- | ------ | ------------ |
| **1. Quota** | `Project.resource_quota` được truyền vào mọi adapter call; adapter reject nếu vượt; **`maxLoadBalancers`** [v4] đếm cả Service `LoadBalancer` do domain adapter/app tạo (admission webhook trong cluster) | Vòng lặp provisioning, người dùng nhập nhầm `nodeCount = 1000`, mỗi domain tạo một LB |
| **2. Ước tính trước** | `estimateCost()` hiển thị ở bước Preview; provision production yêu cầu người dùng xác nhận con số; bản đã xác nhận lưu vào `ProvisioningJob.estimated_cost` để đối chiếu với OpenCost sau này. **Bắt buộc liệt kê** control plane (EKS/GKE ≈ 0,10 USD/giờ; AKS free tier không SLA), NAT gateway (≈ 32 USD/tháng + data), load balancer; bảng giá tĩnh có `pricingAsOf` [v4] | Bất ngờ về hóa đơn — ba mục trên là nguyên nhân số một |
| **3. TTL** | `Project.expires_at` + `expiry_action`. **`WARN`** (mặc định BYOC): cảnh báo owner ở 72h / 24h / 1h, đánh dấu project `EXPIRED` trên Portal, **không** đụng tài nguyên. **`TEARDOWN`** (mặc định MANAGED, hoặc BYOC do owner tự chọn **và** không có environment `is_production` đã deploy): cảnh báo như trên rồi tự dọn; ghi `AuditLog(actor_type = SYSTEM)` **trước** khi xóa [v4] | Cluster demo bị quên, chạy cả tháng — mà **không** tạo rủi ro xóa nhầm production của khách. v3 để cron tự xóa mọi project quá hạn: xóa nhầm cluster production trong tài khoản người khác là rủi ro pháp lý, không phải bug |
| **4. Sổ tài nguyên + tag + quét** | `ProvisionedResource` ghi trước khi tạo; tag `udp.*` trên mọi tài nguyên; `orphan-scan.job` mỗi 10 phút gọi `listTaggedResources()` để phát hiện K8S_MANAGED và `ORPHAN_SUSPECTED`; `GET /admin/orphan-resources` | Tài nguyên còn sót sau khi job chết, ELB/EBS do K8s tạo mà sổ chưa biết |

> Cost Management (OpenCost/Kubecost) vẫn là domain Tier 3 dành cho *hiển thị chi phí*. Bốn lớp trên là *guardrail*, thuộc phần lõi và phải có ngay từ đầu — khác nhau về mục đích, không thay thế nhau.

### 4.5 Ngữ nghĩa thất bại của `ResourceStep` — hợp đồng thật của adapter [NEW v4 — lõi kỹ thuật của C3]

ADR-08 quyết định nguồn sự thật nằm ở tag trên tài nguyên. Mục này biến quyết định đó thành một hợp đồng kiểm được: **máy trạng thái của một `ResourceStep`, và hành vi khôi phục xác định tại từng cạnh**. Đây cũng chính là lưới mà **E15** chạy, nên thiết kế và phép đo khớp nhau từng ô.

#### Máy trạng thái

```mermaid
stateDiagram-v2
    [*] --> ABSENT : chưa có gì
    ABSENT --> CREATING : ghi sổ TRƯỚC lời gọi
    CREATING --> CREATED : API trả về, ghi provider_id
    CREATED --> READY : waitReady() xong
    READY --> DELETING : teardown hoặc compensation
    READY --> CREATING : khách xoá ngoài luồng, phải tạo lại [v4.10]
    CREATED --> CREATING : đã tạo nhưng tra lại không còn [v4.10]
    CREATING --> DELETING : compensation hàng chưa xong [v4.10]
    CREATED --> DELETING : compensation hàng chưa waitReady [v4.10]
    DELETING --> DELETED : delete() trả về, hoặc NOT_FOUND
    DELETING --> ORPHAN_SUSPECTED : delete() thất bại quá số lần thử
    CREATING --> ORPHAN_SUSPECTED : lookup() thấy tài nguyên nhưng không khớp sổ

    note right of READY
        [v4.10] Hai cạnh về `CREATING` là hệ quả
        bắt buộc của hàng K7: bảng khôi phục nói
        "khi resume tạo ⇒ tạo lại", nhưng bản v4.9
        không có cạnh nào cho việc đó. Không có nó,
        sổ giữ mãi `provider_id` của thứ khách đã
        xoá, và teardown sau đó xoá một id không
        tồn tại trong khi tài nguyên THẬT rò.
    end note

    note right of CREATED
        [v4.10] CHỈ `READY` là xong. Trả sớm
        ở `CREATED` làm K4 sai âm thầm mà
        lưới vẫn xanh 9/10 ô.
    end note

    note right of CREATING
        Trạng thái NGUY HIỂM NHẤT:
        ta đã nói mình sẽ tạo,
        nhưng chưa biết đã tạo được chưa.
        Mọi lần resume PHẢI gọi lookup() ở đây.
    end note

    note right of ORPHAN_SUSPECTED
        KHÔNG phải trạng thái cuối im lặng.
        orphan-scan.job và GET /admin/orphan-resources
        hiển thị kèm chi phí đang chạy theo USD/giờ.
    end note
```

#### Bảng khôi phục theo từng điểm crash

Đây là hợp đồng mà mọi Cloud Adapter phải thỏa, và là **lưới ô của E15**. Với mỗi điểm, cột cuối là điều Terraform hoặc Pulumi làm khác — đó là chỗ đối chứng có ý nghĩa.

| # | Crash xảy ra ở đâu | Trạng thái trong sổ | Resume làm gì | Kết quả bắt buộc | Terraform / Pulumi làm gì |
| - | ------------------- | ------------------- | ------------- | ---------------- | -------------------------- |
| **K1** | Trước khi ghi sổ | Không có hàng | Chạy `lookup()`; không thấy thì `create()` bình thường | Không tạo trùng | Giống nhau, an toàn |
| **K2** | **Sau khi ghi sổ, trước khi gọi API** | `CREATING`, `provider_id = NULL` | `lookup()` theo tag; không thấy thì `create()` | Không tạo trùng | State chưa ghi gì; refresh không thấy; an toàn |
| **K2b** | **`lookup()` trả `indeterminate`** (cửa sổ lan truyền tag của API tagging nhất quán cuối; với `cluster`/`nodegroup` — tra qua EKS API — là throttling/lỗi tạm thời của lời gọi liệt kê) | `CREATING`, `provider_id = NULL` | **Cấm `create()`.** Retry có backoff tới `LOOKUP_INDETERMINATE_MAX_ATTEMPTS`; hết lượt thì job sang `FAILED` và hàng **giữ `CREATING`** | Không tạo trùng, và lượt job sau vẫn hội tụ được về `READY` — hàng ở `CREATING` đúng là trạng thái mà K2/K3 đã xử lý được khi resume. **Không** đặt `ORPHAN_SUSPECTED`: trạng thái đó không có cạnh ra, nên một blip mạng sẽ khoá step vĩnh viễn và vỡ chính yêu cầu (b) của I31 | Refresh đọc `null` rồi `apply` tạo tài nguyên thứ hai — cùng chế độ hỏng, không có chỗ nào phân biệt "chưa thấy" với "không có" |
| **K3** | **Sau khi API trả về, trước khi ghi `provider_id`** | `CREATING`, `provider_id = NULL` | `lookup()` **thấy** tài nguyên, gắn `provider_id` vào hàng đã có, chuyển `CREATED` | **Không tạo trùng** | **Đây là ô Terraform thua:** tài nguyên tồn tại nhưng không có trong state. `apply` kế tiếp tạo **tài nguyên thứ hai**, hoặc lỗi `AlreadyExists` phải `import` bằng tay |
| **K4** | Giữa `create()` và `waitReady()` | `CREATED` | `lookup()` xác nhận còn, gọi lại `waitReady()` | Idempotent | Tương đương |
| **K5** | Giữa các step | Các hàng trước là `READY` | Tiếp từ step kế tiếp | Không làm lại việc đã xong | Tương đương |
| **K6** | Giữa compensation | Một số `DELETED`, một số `READY` | Tiếp tục theo thứ tự ngược từ hàng chưa `DELETED` | Không xóa nhầm thứ đã xóa (`NOT_FOUND` là thành công) | `destroy` chạy lại được, nhưng nếu state lệch thì bỏ sót |
| **K7** | Khách **xóa tài nguyên ngoài luồng** giữa chừng | `READY` nhưng cloud không còn | `lookup()` trả `null` khi teardown ⇒ coi như `DELETED`; khi resume tạo ⇒ tạo lại | Hội tụ về trạng thái mong muốn | `refresh` phát hiện được, nhưng cần một lần chạy riêng |
| **K8** | Khách **xóa tag `udp.key`** | `READY`, `provider_id` đã có | `lookup()` theo tag trả `null`, **nhưng** `provider_id` trong sổ vẫn dùng được để tra trực tiếp | Không tạo trùng, nhờ đường dự phòng theo id | Không áp dụng (Terraform không dựa vào tag) |
| **K9** | Worker mất kết nối DB nhưng **vẫn gọi được cloud** | Lease đã hết hạn, worker khác đã nhận | Worker cũ bị **fencing** chặn ở lần ghi kế tiếp vì `version` đã đổi | Chỉ một worker tác động lên cloud | Lock của Terraform chặn worker thứ hai, nhưng lock kẹt nếu tiến trình chết mà không nhả |
| **K10** | **Mất sạch sổ** giữa chừng (database khôi phục từ backup cũ, hoặc bảng bị xóa) | Không còn hàng nào | `rebuildLedgerFromCloud()` quét theo tag `udp.project`, đọc `udp.key` của từng tài nguyên để dựng lại hàng, rồi tiếp tục | **Hội tụ đúng**, không tạo trùng, không mồ côi | **Đây là ô quyết định của C3:** mất state file thì Terraform **mù hoàn toàn** — `plan` coi như chưa có gì và sẽ tạo lại tất cả, hoặc lỗi `AlreadyExists` hàng loạt phải `import` từng tài nguyên bằng tay |

> **Vì sao K3 là ô quan trọng nhất:** đó là cửa sổ giữa "cloud đã tạo xong" và "ta đã biết điều đó". Cửa sổ này tồn tại trong **mọi** hệ thống ghi state sau khi hành động, và nó là lý do `terraform import` tồn tại. UDP đóng nó bằng hai thứ: ghi sổ **trước** (quy tắc 1 của ADR-08) nên ta biết mình *đã định* tạo gì, và `lookup()` theo tag (quy tắc 2) nên ta tìm lại được thứ đã tạo mà không cần biết id. **E15 đo đúng ô này** trên cả ba hiện thực.

#### Lược đồ tag là hợp đồng hạng nhất

Vì tag **là** nguồn sự thật (ADR-08), nó phải được đặc tả chặt như một schema, không phải như metadata trang trí.

| Tag | Bắt buộc | Nội dung | Ai đọc |
| --- | -------- | -------- | ------ |
| `udp.project` | Có | UUID của project | `orphan-scan.job`, `GET /admin/orphan-resources`, script dọn thủ công |
| `udp.key` | Có | `idempotencyKey` của step: `{projectId}:{step}:{kind}:{name}` | `lookup()` — **đây là tag mà tính đúng đắn phụ thuộc vào** |
| `udp.owner` | Có | Email chủ project | Truy vết khi cần liên hệ |
| `udp.ttl` | Nếu project có `expires_at` | ISO timestamp | `project-ttl.job` |
| `udp.managed` | Có | `"true"` | Phân biệt tài nguyên của UDP với tài nguyên khách tự tạo trong cùng tài khoản |

**Ba quy tắc bắt buộc về tag:**

| # | Quy tắc | Lý do |
| - | ------- | ----- |
| 1 | Tag phải được gắn **trong cùng lời gọi tạo tài nguyên**, không phải bằng một lời gọi `TagResource` riêng sau đó | Một lời gọi tag riêng tạo ra cửa sổ crash mới: tài nguyên tồn tại nhưng không có tag, tức là `lookup()` không tìm thấy và ta tạo trùng. Đây chính là ô K3 xuất hiện lần thứ hai |
| 2 | API **không cho gắn tag lúc tạo** phải dùng **tên tất định** thay thế: tên tài nguyên tự nó chứa `idempotencyKey` đã băm, và `lookup()` tra theo tên | Không phải API nào cũng cho tag khi tạo. Adapter phải khai báo mình dùng đường nào; contract test kiểm điều đó |
| 3 | `provider_id` trong sổ là **đường dự phòng thứ hai** cho `lookup()` khi tra theo tag không ra | Đây là câu trả lời cho ô K8: khách xóa tag thì ta vẫn còn id. Hai đường độc lập, hỏng một vẫn còn một |

> **Giới hạn trung thực:** nếu khách xóa tag **và** sổ mất `provider_id` (crash đúng ở K3 rồi khách xóa tag trước khi ta resume), `lookup()` không tìm thấy và adapter sẽ tạo trùng. Đây là kịch bản còn lại duy nhất chưa xử lý được, ghi ở §16. Terraform ở kịch bản tương đương cũng tạo trùng hoặc báo lỗi phải sửa tay.

#### Tài nguyên do Kubernetes sinh ra — chỗ mọi state file đều mù

Một `Service` kiểu `LoadBalancer` làm cloud-controller-manager tạo **ELB và ENI**; một `PersistentVolumeClaim` tạo **EBS**. Adapter không gọi API nào để tạo chúng, nên:

- **Không state file nào biết chúng tồn tại.** Terraform quản lý cluster nhưng không quản lý thứ mà workload chạy trong cluster sinh ra.
- Chúng **giữ tham chiếu tới VPC và subnet**, nên `DeleteVpc` thất bại với lỗi `DependencyViolation` — và thất bại **vĩnh viễn**, vì không có gì tự dọn chúng sau khi cluster bị xóa.
- Hậu quả trong mô hình BYOC: NAT gateway và load balancer tiếp tục tính tiền trong tài khoản của khách sau khi họ tưởng đã xóa project.

UDP xử lý bằng ba bước, và đây là ví dụ cụ thể nhất cho luận điểm *"state file không biết đủ"*:

1. `listTaggedResources()` quét theo tag của cluster để **phát hiện** ELB, ENI, EBS mang tag do Kubernetes gắn (`kubernetes.io/cluster/<name>`), ghi vào sổ **với `step = 'K8S_MANAGED'`** và `kind` tương ứng ([v4.10] bảng `provisioned_resources` không có cột boolean nào cho việc này; `CreatedResource.managedByK8s` là kết quả phát hiện từ cloud, còn trong sổ thì tính chất đó nằm ở `step`)
2. Teardown xóa **workload trước** (Service, PVC), rồi **chờ** ELB, ENI, EBS thực sự biến mất khỏi cloud, rồi mới xóa network
3. Thứ không biến mất sau timeout được đánh `ORPHAN_SUSPECTED` kèm chi phí ước tính, hiển thị ở `GET /admin/orphan-resources` — **không im lặng bỏ qua**

### 4.6 `ClusterAccess` — đường duy nhất chạm vào cluster của tenant [NEW v4 — hiện thực ADR-06]

ADR-06 quyết định *cách* control plane vào cluster; mục này là interface mà cả ba bên đi qua. Trước v4 nó chỉ tồn tại dưới dạng một dòng phác trong cây thư mục §3.1, trong khi §7.3, §8.1 và §8.3 đều phụ thuộc vào nó.

**Nguyên tắc:** không code nghiệp vụ nào được tự dựng kubeconfig, tự gọi `TokenRequest`, hay tự biết cluster ở chế độ `direct` hay `agent`. Mọi thứ đi qua interface này, nên đổi chế độ không chạm vào luồng nghiệp vụ.

```typescript
type ClusterAccessMode = "direct" | "agent";

/**
 * [v4.10] Cổng Kubernetes — TÁCH VERB ĐỌC/GHI Ở TẦNG KIỂU.
 *
 * Trước v4.10 `KubernetesClient` được dùng ở `getClient()` mà chưa từng được định nghĩa.
 * Định nghĩa nó thành hai phương thức theo nhóm verb, không phải một client kiểu SDK, vì
 * bất biến I32 chiều (c) nói hệ thống **không bao giờ** tự sửa drift. Cho hàm quét drift
 * nhận `ReadOnlyKubernetesClient` biến điều đó thành tính chất của KIỂU: nó *không thể*
 * gọi verb ghi. Đếm lời gọi trên một hiện thực giả vẫn giữ làm lớp thứ hai, nhưng một
 * phép đếm chỉ bắt được lỗi sau khi nó xảy ra.
 */
type K8sReadVerb = "get" | "list" | "watch";
type K8sWriteVerb =
  | "create" | "update" | "patch" | "replace" | "delete" | "deletecollection" | "apply";

interface ObjectRef {
  apiVersion: string;
  kind: string;
  namespace?: string;
  name?: string;
  labelSelector?: string;
}

interface ReadOnlyKubernetesClient {
  read<T>(verb: K8sReadVerb, ref: ObjectRef): Promise<T | null>;
}

interface KubernetesClient extends ReadOnlyKubernetesClient {
  write(verb: K8sWriteVerb, ref: ObjectRef, body?: unknown): Promise<void>;
}

/**
 * [v4.10] Nửa CHỈ ĐỌC của chính cổng vào cluster.
 *
 * Tách hai nhóm verb chỉ là một nửa việc; nửa còn lại là cái cổng để lấy client. Nếu
 * hàm quét drift nhận cả `ClusterAccess` thì nó gọi `getClient()` và có ngay trong tay
 * một client GHI ĐƯỢC, và lời khai ngay trên ("cho hàm quét drift nhận
 * `ReadOnlyKubernetesClient` biến điều đó thành tính chất của KIỂU") không có hiệu lực.
 * Nó đã không có hiệu lực từ v4 cho tới P21, và chính chú thích của bộ hợp đồng khi ấy
 * đang nói "tầng một là kiểu" trong khi tầng đó rỗng.
 */
interface ReadOnlyClusterAccess {
  readonly mode: ClusterAccessMode;
  readonly clusterId: string;
  getClient(as: ControlPlaneIdentity): Promise<ReadOnlyKubernetesClient>;
}

/** Danh tính bên gọi — quyết định SA nào được cấp (§12.2). KHÔNG do bên gọi tự khai */
type ControlPlaneIdentity = "workload" | "traffic" | "tooling";

interface ClusterAccess extends ReadOnlyClusterAccess {
  readonly mode: ClusterAccessMode;
  readonly clusterId: string;

  /**
   * Client Kubernetes đã xác thực bằng bound SA token 1 giờ của ĐÚNG identity.
   * Token được cache trong bộ nhớ và xin lại trước hạn; KHÔNG BAO GIỜ ghi xuống
   * database hay đĩa (I24). Với mode = "agent", client này gửi lệnh qua gRPC stream.
   */
  getClient(as: ControlPlaneIdentity): Promise<KubernetesClient>;

  /**
   * Gọi một Service trong cluster mà KHÔNG phơi nó ra Internet, qua API-server
   * service proxy: /api/v1/namespaces/{ns}/services/{scheme}:{name}:{port}/proxy/{path}
   * Đây là cách Prometheus nội bộ được truy vấn (ADR-06) — [v4.11, D-P30] bởi Service 1, thay
   * cho Service 3 (S3 nhờ S1 đo qua `/internal/environments/:envId/metrics`). RBAC mở
   * `services/proxy` trên mọi service trong `udp-system`, không chỉ service của nguồn metrics —
   * [v4.12, Plan #68, D-P60] thắt bằng `resourceNames` không làm được vì lúc bootstrap chưa biết
   * tên Service mà adapter sẽ tạo. Bảo đảm còn lại là `proxyService` chỉ gọi được service trong
   * `udp-system` (chiều âm đã đo: gọi Service `prometheus` ở namespace `udp` bị API server trả 403,
   * `test:real`).
   */
  proxyService(target: {
    namespace: string; service: string; port: number; scheme: "http" | "https";
  }, path: string, init?: RequestInit): Promise<Response>;

  /**
   * [v4.12, Plan #61 61d-2b-1] Khoá CÔNG KHAI mà API server dùng để ký token ServiceAccount của chính
   * cluster này — đường duy nhất Service 1 kiểm được token của một CI chạy TRONG cụm (§8.3). Đọc
   * `/.well-known/openid-configuration` rồi `/openid/v1/jwks` TRÊN kết nối API server đã xác thực, KHÔNG
   * theo `jwks_uri` của discovery: như vậy phép kiểm không phụ thuộc một địa chỉ ngoài, và cụm riêng tư vẫn
   * kiểm được. Quyền đến từ ClusterRoleBinding MẶC ĐỊNH `system:service-account-issuer-discovery` của
   * Kubernetes (nhóm `system:serviceaccounts`) nên §12.2 không cấp thêm gì và bootstrap không đổi.
   * Cố ý KHÔNG đặt ở `ReadOnlyClusterAccess`: đường quét drift không cần khoá, và để ở nửa đầy đủ thì
   * `readOnlyAccess()` không phải chuyển tiếp gì.
   */
  issuerKeys(): Promise<{
    issuer: string; algorithms: readonly string[]; jwks: unknown;
  }>;

  /** Kiểm nhanh trước khi chạy luồng dài: endpoint có tới được, token có cấp được */
  probe(): Promise<AdapterResult<{ reachable: boolean; serverVersion?: string }>>;
}
```

**Ba ràng buộc mà interface này cưỡng chế, không phải khuyến nghị:**

| Ràng buộc | Vì sao nó nằm ở đây chứ không ở tài liệu hướng dẫn |
| --------- | --------------------------------------------------- |
| `getClient(as)` **bắt buộc** khai identity | Không có tham số này thì ba ServiceAccount của §12.2 vô nghĩa: mọi bên sẽ dùng chung token mạnh nhất và bất biến I25 quay về chỗ chỉ được bảo đảm bằng kỷ luật lập trình |
| Service 3 **không** có đường lấy `ResolvedCredential` | Nó nhận `ClusterAccess` đã dựng sẵn từ `POST /internal/clusters/:id/token` của Service 1. Interface không phơi credential nên Service 3 **không thể** giải mã credential của tenant kể cả khi muốn (ADR-06) |
| `proxyService` là **cách duy nhất** gọi service trong cluster | Nếu adapter tự `fetch` tới một ClusterIP, nó sẽ không chạy khi control plane nằm ngoài VPC, và sẽ vòng qua egress guard của T11. Lint chặn `fetch` trực tiếp trong thư mục adapter (§13.2) |

> **Vì sao `probe()` tồn tại:** §8.1 và §8.3 là những luồng dài. Phát hiện "không vào được cluster" ở phút thứ 12 sau khi đã tạo nửa hạ tầng là đúng cái ADR-02 và preflight của §4.2 sinh ra để tránh. `probe()` là phiên bản tương ứng cho tầng cluster.

---

## 5. Domain Adapter

### 5.1 Phân loại Adapter

```mermaid
graph TD
    ROOT["Domain Adapter Layer\nPluggable — mỗi domain bật tắt độc lập\nMỗi tool trong domain là 1 adapter riêng"]

    ROOT --> HEAVY["HEAVY Adapter — 9 domain\nLogic hoàn toàn riêng biệt mỗi tool\nAPI khác nhau — không dùng chung chuẩn mở"]
    ROOT --> LIGHT["LIGHT Adapter — 7 domain\nChung giao thức tiêu thụ\nProvisioning va auth van rieng tung tool"]
    ROOT --> NOTADAPTER["KHONG phai Domain Adapter\nContainer Runtime va K8s cluster: do Cloud Adapter provision\nFeature Flag: service built-in cua UDP"]

    HEAVY --> H1["CI/CD\nGitHub Actions · GitLab CI\nJenkins · CircleCI · Tekton · Drone"]
    HEAVY --> H2["Infrastructure IaC\nCrossplane · ACK · Config Connector\nTerraform · Pulumi"]
    HEAVY --> H3["GitOps\nArgo CD · Flux CD"]
    HEAVY --> H4["Security Scanning\nTrivy · Snyk · Aqua Security\nOWASP ZAP · Checkov · Falco · Grype"]
    HEAVY --> H5["Service Mesh\nIstio · Linkerd · Consul Connect · Kuma\ncung cap mesh.traffic-split"]
    HEAVY --> H6["Ingress — NEW v4\nNGINX Ingress · Traefik\ncung cap ingress.traffic-split"]
    HEAVY --> H7["Progressive Delivery\nFlagger · Argo Rollouts · Spinnaker\ncung cap traffic.control — EXCLUSIVE"]
    HEAVY --> H8["Database Operators\nCloudNativePG · MongoDB Operator\nMySQL Operator · Redis Operator"]
    HEAVY --> H9["Policy and Governance\nOPA Gatekeeper · Kyverno"]

    LIGHT --> L0["Secrets Management\nVault · Sealed Secrets · External Secrets\nAWS SM · GCP SM · Azure KV\nChuan tieu thu: CSI Driver / ESO"]
    LIGHT --> L1["Container Registry\nECR · GAR · ACR · Docker Hub\nGHCR · Harbor\nChuan: OCI"]
    LIGHT --> L2["Monitoring\nPrometheus+Grafana · VictoriaMetrics\nDatadog · New Relic · Dynatrace\nChuan: OpenTelemetry / PromQL"]
    LIGHT --> L3["Logging\nLoki · ELK · OpenSearch\nSplunk · Datadog Logs\nChuan: Fluent Bit / OTLP"]
    LIGHT --> L4["Tracing\nJaeger · Tempo · Zipkin\nChuan: OpenTelemetry"]
    LIGHT --> L5["Cost Management\nOpenCost · Kubecost\nChuan: doc tu metrics.query"]
    LIGHT --> L6["Artifact and Package Registry\nArtifactory · Nexus · GitHub Packages\nChuan: OCI"]
```

> **Ba điểm sửa so với v3 [v4]:** (1) **Progressive Delivery** bị thiếu hẳn trong sơ đồ v3 dù nó là một trong hai đóng góp chính; (2) **Cost Management** bị xếp Heavy trong sơ đồ nhưng Light trong bảng ngay bên dưới — thống nhất là Light, vì cả OpenCost lẫn Kubecost đều tiêu thụ `metrics.query`; (3) **Container Orchestration** không còn nằm dưới nhánh Domain Adapter, vì nó do Cloud Adapter provision chứ không phải một adapter cắm được. Tổng: **9 Heavy + 7 Light = 16 Domain Adapter**, khớp danh mục §5.5 và bảng `DomainCatalog` §2.2.

| Loại               | Đặc điểm                                                                                                                                            | Domain                                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Heavy**          | Logic hoàn toàn riêng biệt giữa các tool, API khác nhau, không dùng chung chuẩn mở nào, mỗi tool cần 1 adapter viết từ đầu                          **9 domain:** CI/CD · Infrastructure IaC · GitOps · Security Scanning · Service Mesh · **Ingress** · Progressive Delivery · Database Operators · Policy & Governance |
| **Light**          | **Chung giao thức tiêu thụ** (OCI, OTLP/Prometheus remote-write, Fluent Bit, CSI/ESO) nên phần *app dùng nó* giống nhau; nhưng phần *provisioning và xác thực* vẫn riêng từng tool (ECR cần refresh token IAM 12 giờ, GHCR dùng PAT, Harbor dùng robot account; Vault và AWS Secrets Manager khác hẳn cách auth). v3 nói "1 implementation phục vụ nhiều tool" là quá lời — v4: một `SaaSAdapter`/`HelmBasedAdapter` base + phần auth riêng **7 domain:** Container Registry · Monitoring · Logging · Tracing · Secrets Management · Cost Management · Artifact Registry |
| **Built-in**       | Không phải adapter — là service tự xây tích hợp sẵn trong UDP, không thể thay thế bằng tool ngoài                                                   | Feature Flag Service (OpenFeature standard)                                                                                              |
| **Infrastructure** | Không phải Domain Adapter — là Cloud Adapter provision trực tiếp, làm nền tảng cho toàn bộ domain khác hoạt động                                    | Container Runtime (containerd) · Kubernetes Cluster (EKS / GKE / AKS) · Docker (build only trong CI)                                     |

### 5.2 DomainAdapter Interface [v4: scope, day-2, rebind, base class]

```typescript
type DomainType =
  | "CICD"
  | "CONTAINER_REGISTRY"
  | "INFRA"
  | "GITOPS"
  | "MONITORING"
  | "LOGGING"
  | "TRACING"
  | "SERVICE_MESH"
  | "INGRESS"               // [v4] tách khỏi mesh: nginx/traefik cung cấp ingress.traffic-split
  | "SECRETS"
  | "SECURITY"
  | "POLICY"
  | "DATABASE"
  | "PROGRESSIVE_DELIVERY"
  | "COST"
  | "ARTIFACT_REGISTRY";
// 16 giá trị. Đây là kiểu TypeScript suy ra từ registry, KHÔNG phải enum trong DDL:
// database cưỡng chế cùng danh sách này bằng khóa ngoại tới bảng `DomainCatalog`
// được đồng bộ lúc khởi động (§2.2). Xem §5.3 để biết vì sao khác biệt đó là
// điều kiện cần của chỉ số "0 file" ở C2.

interface DomainToolConfig {
  [key: string]: unknown; // validated by Zod before passing to adapter
}

/** Bối cảnh đầy đủ mà adapter cần — thay cho việc chỉ truyền ClusterInfo */
interface DomainAdapterContext {
  cluster: ClusterInfo;
  /** [v4 — ADR-06] Client K8s đã xác thực bằng bound SA token; adapter KHÔNG tự lấy kubeconfig */
  k8s: ClusterAccess;
  /** Với adapter scope = "namespace": environment đích. Với scope = "cluster": undefined */
  environment?: { id: string; name: string; k8sNamespace: string; isProduction: boolean };
  /** [v4.11, D-P29] MỌI environment của project — adapter cluster-scoped dựng CR theo từng env */
  environments: readonly { id: string; name: string; k8sNamespace: string; isProduction: boolean }[];
  /** Namespace hệ thống cho tooling cluster-scoped: "udp-system" */
  systemNamespace: string;
  quota: ResourceQuota;
  /** Giá trị mà các adapter khác đã cung cấp — đọc từ bảng CapabilityBinding, không phải bộ nhớ worker */
  resolved: Record<CapabilityId, CapabilityBinding>;
  tags: Record<string, string>;
  /**
   * [v4.12, Plan #61 61d-3b] Image mà pipeline của project đẩy ra và khoá CÔNG KHAI đã ký chúng — `null` khi
   * project chưa có khoá ký hay chưa có binding `registry.oci`. Policy admission của Kyverno đòi chữ ký ở ĐÚNG
   * repository này; một policy đòi chữ ký ở mọi image sẽ chặn chính nền tảng.
   *
   * Nullable chứ không optional: `null` buộc bảy chỗ dựng bối cảnh phải quyết, và compiler liệt kê đủ bảy chỗ.
   * Hai đường dựng bối cảnh (áp domain, quét trôi) đọc từ CÙNG một hàm (`signedImagesOf`) — hai lượt truy vấn
   * khác nhau sẽ làm mọi lượt quét báo trôi giả (I32 chiều b).
   */
  signedImages: { repository: string; publicKeys: readonly string[]; registryKind: RegistryPushKind | "other" } | null;
  /** Ghi log tiến trình để Portal stream về cho người dùng */
  progress: (message: string) => void;
  /** [v4] Egress guard: mọi HTTP ra ngoài của adapter (SaaS API, webhook) đi qua đây — chống SSRF (§12 T11) */
  fetch: typeof fetch;
}

/**
 * [v4.10] Bối cảnh KHÔNG GHI ĐƯỢC - thứ mà `detectDrift` nhận.
 *
 * Bất biến I32 chiều (c) nói hệ thống không bao giờ tự sửa drift, và §4.6 nói rõ rằng
 * đó là lý do tách verb đọc khỏi verb ghi. Nhưng `detectDrift` lại nhận một
 * `DomainAdapterContext`, mà `ctx.k8s.getClient()` trả về client đầy đủ - nên lời khai
 * đó không có hiệu lực. Kiểu này đóng cái lỗ hổng ấy: adapter không còn `write` để gọi.
 *
 * Nó cũng là kiểu của mọi hàm SUY DIỄN thuần của hai lớp nền ở §5.2 (`values`,
 * `bindings`, `configureBody`): chúng tính ra cái gì NÊN có, và không có việc gì phải ghi.
 */
interface ReadOnlyAdapterContext extends Omit<DomainAdapterContext, "k8s"> {
  k8s: ReadOnlyClusterAccess;
}

interface DomainAdapter {
  readonly domainType: DomainType;
  readonly toolId: string; // vd: "github-actions", "prometheus-grafana"
  /** [v4] Phiên bản adapter (và chart/operator nó cài) — ghi vào DomainConfig.adapter_version */
  readonly version: string;

  /**
   * [v4] Istio control plane, operator CNPG/Gatekeeper/Kyverno, Argo Rollouts controller đều
   * cluster-scoped: cài MỘT lần vào udp-system. Chỉ CR (VirtualService, Cluster, Policy...)
   * mới theo namespace của environment. v3 bắt mọi adapter "deploy vào namespace env" —
   * không thực hiện được cho nửa số domain.
   */
  readonly scope: "cluster" | "namespace";

  /** Khai báo tĩnh dùng cho validator ở §5.3 */
  readonly capabilities: CapabilityDeclaration;

  /** Zod schema của tool_config — registry tự dùng để validate; trường .describe("secret") được mã hóa khi lưu */
  readonly configSchema: ZodSchema;

  deploy(ctx: DomainAdapterContext, config: DomainToolConfig): Promise<AdapterResult<CapabilityBinding[]>>;
  configure(ctx: DomainAdapterContext, config: DomainToolConfig): Promise<AdapterResult<CapabilityBinding[]>>;

  /** [v4] Day-2: nâng cấp chart/operator lên adapter.version mới mà không teardown */
  upgrade(ctx: DomainAdapterContext, config: DomainToolConfig, fromVersion: string): Promise<AdapterResult<CapabilityBinding[]>>;

  /**
   * [v4.12, Plan #61 61d-3a] Áp lại định nghĩa của một version CŨ mà adapter này khai biết đường đi lên từ đó —
   * thành viên TUỲ CHỌN, và là thành viên thứ tám.
   *
   * Vì sao phải có: §8.6 nói "nâng cấp thất bại thì hạ về bản cũ, không để trạng thái lửng lơ", nhưng registry nạp
   * MỘT bản adapter mỗi tool nên không có instance bản cũ để gọi — cổng `rollback` của đường nâng cấp vì vậy cắm
   * cứng FAILED, và mọi lần nâng cấp thất bại kết thúc ở `ROLLBACK_FAILED` với cụm KHÔNG được hạ về. Một adapter
   * khai được đường đi lên từ `1.0.0` thì nó cũng mang định nghĩa của `1.0.0`, nên chính nó là bên duy nhất áp lại
   * được. Vắng nó: hành vi y như trước (rollback thất bại, kêu to) — nên adapter chưa bao giờ đổi version không
   * phải hiện thực gì.
   */
  restoreTo?(ctx: DomainAdapterContext, config: DomainToolConfig, version: string): Promise<AdapterResult<CapabilityBinding[]>>;

  /**
   * [v4] Day-2: so trạng thái thật trên cluster với cấu hình mong muốn (helm diff, CR spec).
   *
   * [v4.10] Nhận `ReadOnlyAdapterContext`, không phải `DomainAdapterContext`: I32 chiều
   * (c) là tính chất của KIỂU trước, rồi mới là một phép đếm. Đây là thay đổi chữ ký duy
   * nhất sau khi bề mặt interface được đóng băng (tag `adapter-interface-v1`) — chỉ quyền của một tham số bị thu
   * hẹp, không đổi tên nào. **[v4.12, 61d-3a]** Thay đổi thứ hai là một thành viên TUỲ CHỌN thêm vào
   * (`restoreTo?`), nên bề mặt giờ là **8 + 6**; cả hai thay đổi đều được ghi ở E1 (§14.1).
   */
  detectDrift(ctx: ReadOnlyAdapterContext, config: DomainToolConfig): Promise<AdapterResult<{ drifted: boolean; details?: string }>>;

  /**
   * [v4] Được gọi khi provider của một capability mà adapter này `requires` đổi
   * (đổi Prometheus sang Datadog ⇒ Flagger phải trỏ metric server mới).
   * v3 không có hook này nên consumer giữ endpoint cũ vĩnh viễn sau khi swap.
   */
  onDependencyChanged(ctx: DomainAdapterContext, config: DomainToolConfig, changed: CapabilityBinding): Promise<AdapterResult<void>>;

  healthcheck(ctx: DomainAdapterContext): Promise<AdapterResult<{ healthy: boolean; details?: string }>>;

  /** reason cho phép adapter giữ lại dữ liệu (PVC) khi chỉ đổi tool, và dọn sạch khi tắt domain */
  teardown(ctx: DomainAdapterContext, reason: "disable" | "switch" | "project-teardown"): Promise<AdapterResult<void>>;
}

/** [v4] CI/CD adapter mở rộng thêm phần webhook — v3 nhắc ở §8.3 nhưng không có trong interface */
/**
 * [v4.10] Hai kiểu dưới đây trước v4.10 được DÙNG ở `CicdDomainAdapter` mà chưa từng
 * được định nghĩa, nên interface đó không dịch được.
 */
interface WebhookDeployEvent {
  /** `toolId` của adapter đã phân tích, ví dụ `"github-actions"` */
  provider: string;
  repo: string;
  /** Nhánh hoặc tag đã đẩy */
  ref: string;
  commitSha: string;
  /** Tên environment đích, suy từ `ref` theo cấu hình Golden Path */
  environment: string;
  /** Image đã build, nếu payload có. Vắng nghĩa là pipeline chưa push */
  imageRef?: string;
  actor: string;
  /** [v4.11, D-P27] Bốn trường mà §8.3 dùng nhưng kiểu v4.10 thiếu */
  /** Id của LƯỢT chạy — khoá chống trùng; chạy lại phải ra id khác */
  pipelineId: string;
  status: "success" | "failure";
  /** Cho Lead Time của DORA — không suy được từ `commitSha` */
  commitTimestamp?: string;
  /** Deployment/Rollout đã có trong namespace của environment; container cùng tên */
  workloadName: string;
}

/**
 * [v4.11, D-P28] Một bước mà domain KHÁC góp vào pipeline Golden Path — IaC chạy trong CI
 * (Terraform, Pulumi, Ansible) và máy quét chạy trong CI (Checkov, Grype, ZAP). CI/CD adapter chỉ
 * biết hình này; nó dựng bước theo cú pháp của mình.
 */
interface PipelineStep {
  /** `toolId` của adapter góp bước */
  tool: string;
  name: string;
  /** Trước khi dựng image (IaC, quét IaC) hay sau (quét image, DAST) */
  phase: "before-build" | "after-build";
  /** Image chạy bước — bước không cài công cụ lên máy chạy của CI */
  image: string;
  commands: string[];
  /** Giá trị CÔNG KHAI */
  env: Record<string, string>;
  /** TÊN biến bí mật mà CI phải cung cấp — UDP không bao giờ đặt giá trị bí mật vào template */
  secretEnv: string[];
}

interface PipelineTemplateParams {
  projectSlug: string;
  environments: { name: string; isProduction: boolean }[];
  /** Địa chỉ registry lấy từ `CapabilityBinding` của `registry.oci` */
  registryRef: string;
  /** Flag mà template gắn sẵn nhãn `ff` cho (§6.8) */
  flagKeys: string[];
  rolloutStrategy: "udp-driven" | "tool-driven";
  /** [v4.11, D-P28] Bước của mọi tool đang bật khai `pipelineSteps`; rỗng khi không có */
  steps: PipelineStep[];
  /** [v4.11, Plan #48, D-P36] Runtime của project — bước test theo lệnh và image của runtime */
  languageRuntime: string;
}

interface CicdDomainAdapter extends DomainAdapter {
  verifySignature(headers: Record<string, string>, rawBody: Buffer, secret: Buffer): boolean;   // so sánh hằng thời gian
  parsePayload(rawBody: Buffer): WebhookDeployEvent;
  /** Sinh file pipeline mẫu cho Golden Path (§11) */
  renderPipelineTemplate(params: PipelineTemplateParams): string;
}
```

**Hai base class để C3 đo được phần "đặc thù" thật [v4]:**

| Base class | Dùng cho | Adapter con chỉ phải viết |
| ---------- | -------- | ------------------------- |
| `HelmBasedAdapter` | Hầu hết heavy adapter và light adapter self-hosted: Prometheus, Loki, Istio, Argo CD, Flux, Gatekeeper, CNPG, Harbor, Vault… | Tên chart + repo + values từ `tool_config`, danh sách CRD phải chờ, các CR cần tạo sau khi chart sẵn sàng, cách tính `CapabilityBinding`. `deploy/upgrade/detectDrift/teardown` là `helm upgrade --install` / `helm diff` / `helm uninstall` có sẵn |
| `SaaSAdapter` | Datadog, New Relic, Snyk, GHCR, ECR, GitHub Actions…: **không deploy gì vào cluster**, chỉ cấu hình phía SaaS (API key, webhook, secret trong namespace) | `configure()` gọi API SaaS qua `ctx.fetch`, tạo `Secret`/`ConfigMap` trong namespace env, trả binding. **[v4.10]** `deploy()` của họ này **gọi thẳng** `configure()` — xem ngay dưới |

> **[v4.11, D-P26, D-P27] Lớp nền thứ ba `DescriptorAdapter`** — cho tool không cài gì vào cluster VÀ không gọi API nào lúc cài: registry dịch vụ (GHCR, ECR, Docker Hub…) và CI dịch vụ (GitHub Actions, GitLab CI, CircleCI). Thứ nó để lại đúng một ConfigMap mô tả trong `udp-system` (đích của drift); mô tả được đọc binding đã resolve (CI ghi `registryRef` từ `registry.oci`) và `onDependencyChanged` ghi lại mô tả với binding mới. `SaaSAdapter` giữ cho tool có API phải gọi (Datadog, New Relic, Splunk…). CI/CD bọc thêm `verifySignature`/`parsePayload`/`renderPipelineTemplate` (`CicdAdapter`) quanh lớp nền của họ gốc — mô tả cho CI dịch vụ, Helm cho Jenkins, Tekton, Drone.

> Đây cũng là "adapter không vừa khung" mà E1 cần: nếu `SaaSAdapter` viết được mà không sửa interface, khung không gò ép; nếu phải sửa, số lần sửa là số liệu.

**Ba hàm day-2 là ADR-08 áp cho trục Domain Adapter [v4 — nửa thứ hai của C3]:** `upgrade()`, `detectDrift()` và `onDependencyChanged()` trông như ba tính năng rời rạc, nhưng chúng là **cùng một nguyên tắc** với `lookup()` của Cloud Adapter: *đừng tin sổ sách của mình, đối chiếu với sự thật bên ngoài*.

| | Cloud Adapter | Domain Adapter |
| - | ------------- | -------------- |
| Sự thật nằm ở đâu | Tag trên tài nguyên trong tài khoản cloud | Helm release, spec của CR, kết quả `healthcheck()` trên cluster |
| Hàm đối chiếu | `lookup(tags)` trước mọi `create()` | `detectDrift()` định kỳ, so cấu hình mong muốn với trạng thái thật |
| Sổ sách của UDP | `ProvisionedResource` — gợi ý thứ tự cho compensation | `DomainConfig.adapter_version` và `CapabilityBinding` — cache **dựng lại được** |
| Khi sổ lệch với sự thật | Sự thật thắng: `lookup()` quyết định tạo hay dùng lại | Sự thật thắng: hiển thị drift lên Portal, **không tự ghi đè** (§8.6) |
| Cái tương đương ở công cụ khác | State file của Terraform | Release Secret của Helm, cache trạng thái của Argo CD |
| Chỗ công cụ khác mù | Tài nguyên do Kubernetes sinh ra (ELB, ENI, EBS) | Sửa tay bằng `kubectl edit` giữa hai lần `diff`; và **capability binding** khi provider đổi endpoint |

**Một khác biệt có chủ đích giữa hai trục:** Cloud Adapter **tự hội tụ** khi phát hiện lệch (tạo lại thứ khách đã xóa, dùng lại thứ đã tồn tại), còn Domain Adapter **chỉ báo cáo** drift và để người quyết định. Lý do ở §8.6: trôi cấu hình tooling thường là người vận hành cố ý vá nóng lúc sự cố, còn một VPC biến mất giữa lúc provisioning thì không có cách đọc nào khác ngoài "cần tạo lại". Khác biệt này phải nói rõ khi bảo vệ, vì nếu không nó trông như thiếu nhất quán.

**Bất biến tương ứng:** I31 kiểm ma trận khôi phục của Cloud Adapter (§4.5), I32 kiểm phát hiện drift của Domain Adapter. Hai phép đo đối chứng là **E15** và **E16** (§14.1).

> **Vì sao thêm `environment` vào context:** nếu adapter *namespace-scoped* deploy Loki/Postgres vào một namespace chung cho cả project thì `dev` và `prod` dùng chung hạ tầng — mâu thuẫn với ADR-04. Adapter namespace-scoped nhận namespace của environment và mọi tài nguyên nó tạo đều nằm trong đó; adapter cluster-scoped cài control plane vào `udp-system` và tạo CR theo environment.

### 5.3 Capability Model — ràng buộc giữa các domain [vá B11 — đóng góp C2; v4: anyOf, recommends, exclusive, version, rebind]

Thiết kế v2 rải rác các câu ghi chú kiểu *"Registry cần bật cùng CI/CD"*, *"Flagger cần Service Mesh"* — không có cấu trúc dữ liệu nào biểu diễn chúng. v3 đưa vào `provides / requires / conflicts`. v4 sửa bốn lỗi ngữ nghĩa của v3 và đặt mô hình vào đúng chỗ của nó trong lịch sử: đây là **ngữ nghĩa phụ thuộc của package manager** (Debian `Depends / Recommends / Conflicts / Provides / alternatives`, RPM `Requires / Provides / Conflicts`) và của **OAM `conflictsWith`**, áp dụng cho tổ hợp tooling của IDP.

| Lỗi của v3 | Hậu quả | v4 |
| ---------- | ------- | -- |
| Mọi `requires.optional` gom thành **một nhóm any-of duy nhất** | Tool có hai optional độc lập (`logs.sink` và `traces.sink` đều "có thì tốt") bị chặn sai | `requires: (CapabilityId \| { anyOf: CapabilityId[] })[]` cho ràng buộc cứng; `recommends: CapabilityId[]` cho optional thật (chỉ cảnh báo) |
| `conflicts` theo `toolId`, **một chiều**, ma trận N×N | Thêm tool mới quên khai đối xứng; 60 tool không bảo trì được | **Conflict theo capability độc quyền**: `provides: [{ id: "traffic.control", exclusive: true }]`; hai adapter cùng provide capability exclusive ⇒ xung đột, tự đối xứng. `conflicts` tool-level chỉ còn là ngoại lệ |
| Không có **version** của capability | `metrics.query` của Prometheus (PromQL) và Datadog (DQL) khác ngôn ngữ; consumer không biết binding có tương thích | `provides: [{ id, version: "2.0.0" }]`, `requires: [{ id, constraint: "^2" }]` (semver) |
| `AMBIGUOUS_PROVIDER` giải bằng dropdown nhưng **không có chỗ lưu** lựa chọn; `ctx.resolved` chỉ giữ một binding trong bộ nhớ | Worker restart mất lựa chọn; consumer không rebind khi provider đổi | Bảng `CapabilityPreference`; binding persist trong `CapabilityBinding`; `onDependencyChanged()` được gọi cho mọi consumer sau swap |

```typescript
type CapabilityId =
  | "registry.oci"            // nơi push/pull image
  | "metrics.query"           // nguồn truy vấn metrics cho canary analysis (đi kèm MetricsProvider)
  | "metrics.scrape"          // nơi app expose metrics tới
  | "logs.sink"
  | "traces.sink"             // [v4.11] major = giao thức dây: 1 = OTLP, 2 = Zipkin v2 JSON
  | "mesh.traffic-split"      // chia traffic theo trọng số ở tầng mesh (mịn)
  | "ingress.traffic-split"   // chia traffic mức ingress (kém mịn hơn)
  | "traffic.control"         // [v4] EXCLUSIVE: ai là bên điều khiển traffic (Flagger | Argo Rollouts) — chỉ một
  | "secrets.store"
  | "gitops.sync"             // [v4] EXCLUSIVE: một cluster một GitOps controller
  | "policy.admission"
  | "pipeline.trigger"        // CI có thể được kích hoạt và gửi webhook về
  | "db.instance"
  | "cost.query"
  | "packages.store"          // [v4.11, Plan #35] npm, Maven, PyPI… — Artifact & Package Registry
  | "infra.provision"         // [v4.11, Plan #37] operator trong cluster hay bước pipeline (IaC)
  | "security.scan"           // [v4.11, Plan #37] image, IaC, runtime, DAST, phụ thuộc
  | "object.store";           // [v4.11, Plan #38] kho đối tượng S3-compatible (MinIO)

interface CapabilityDeclaration {
  /** Adapter này cung cấp gì. exclusive = chỉ được có MỘT provider trong cluster */
  provides: { id: CapabilityId; version: string; exclusive?: boolean }[];
  /** Ràng buộc cứng: từng phần tử phải được thỏa; phần tử anyOf cần ít nhất một */
  requires: (
    | { id: CapabilityId; constraint?: string }
    | { anyOf: { id: CapabilityId; constraint?: string }[] }
  )[];
  /** Optional thật: thiếu chỉ cảnh báo, không chặn */
  recommends?: CapabilityId[];
  /** Ngoại lệ tool-level, hiếm dùng — ưu tiên exclusive capability */
  conflicts?: string[];
  /** Gợi ý hiển thị khi thiếu — dùng cho thông báo lỗi có ích */
  hint?: Partial<Record<CapabilityId, string>>;
}

/** Giá trị thực tế sau khi adapter deploy xong — persist trong bảng CapabilityBinding */
interface CapabilityBinding {
  id: CapabilityId;
  version: string;
  providedBy: string;                 // "monitoring:prometheus-grafana"
  environmentId?: string;             // undefined = cluster-scoped
  endpoint?: string;                  // "http://prometheus-server.udp-system:9090"
  attributes?: Record<string, string>;
}
```

**Ví dụ khai báo:**

```typescript
export const flaggerAdapter: DomainAdapter = {
  domainType: "PROGRESSIVE_DELIVERY",
  toolId: "flagger",
  version: "1.38.0",
  scope: "cluster",
  capabilities: {
    provides: [{ id: "traffic.control", version: "1.0.0", exclusive: true }],
    requires: [
      { anyOf: [{ id: "mesh.traffic-split" }, { id: "ingress.traffic-split" }] },
      { id: "metrics.query", constraint: "^2" },   // PromQL-compatible
    ],
    recommends: ["traces.sink"],
    hint: {
      "mesh.traffic-split":
        "Flagger cần Istio/Linkerd (mesh) hoặc NGINX/Traefik (ingress). Bật domain Service Mesh hoặc Ingress.",
    },
  },
  // ...
};

export const argoRolloutsAdapter: DomainAdapter = {
  domainType: "PROGRESSIVE_DELIVERY",
  toolId: "argo-rollouts",
  version: "1.8.0",
  scope: "cluster",
  capabilities: {
    provides: [{ id: "traffic.control", version: "1.0.0", exclusive: true }],   // ⇒ tự xung đột với Flagger
    requires: [
      { id: "metrics.query", constraint: ">=1" },   // Argo hỗ trợ cả Prometheus lẫn Datadog
      { anyOf: [{ id: "mesh.traffic-split" }, { id: "ingress.traffic-split" }] },
    ],
  },
  // ...
};

export const prometheusAdapter: DomainAdapter = {
  domainType: "MONITORING",
  toolId: "prometheus-grafana",
  version: "27.0.0",
  scope: "cluster",
  capabilities: {
    provides: [
      { id: "metrics.query", version: "2.0.0" },   // PromQL
      { id: "metrics.scrape", version: "1.0.0" },
    ],
    requires: [],
  },
  // ...
};

export const datadogAdapter: DomainAdapter = {
  domainType: "MONITORING",
  toolId: "datadog",
  version: "3.0.0",
  scope: "cluster",
  capabilities: {
    provides: [
      { id: "metrics.query", version: "1.0.0" },   // DQL — KHÔNG thỏa constraint "^2" của Flagger ⇒ validator báo rõ
      { id: "metrics.scrape", version: "1.0.0" },
      { id: "logs.sink", version: "1.0.0" },
    ],
    requires: [],
  },
  // ...
};

export const githubActionsAdapter: CicdDomainAdapter = {
  domainType: "CICD",
  toolId: "github-actions",
  version: "1.0.0",
  scope: "namespace",
  capabilities: {
    provides: [{ id: "pipeline.trigger", version: "1.0.0" }],
    requires: [{ id: "registry.oci" }],   // CI build image thì phải có chỗ push
    recommends: ["gitops.sync"],
  },
  // ...
};
```

**Thuật toán validate + sắp thứ tự deploy:**

```typescript
function validateAndOrder(
  selected: { domainType: DomainType; toolId: string }[],
  prefs: CapabilityPreference[],
): ValidationResult {
  const adapters = selected.map((s) => registry.get(s.domainType, s.toolId));
  const key = (a: DomainAdapter) => `${a.domainType}:${a.toolId}`;

  // 1. Provider map
  const provided = new Map<CapabilityId, { by: string; version: string; exclusive: boolean }[]>();
  for (const a of adapters)
    for (const p of a.capabilities.provides)
      provided.set(p.id, [...(provided.get(p.id) ?? []), { by: key(a), version: p.version, exclusive: !!p.exclusive }]);

  // 2. Exclusive capability ⇒ tối đa MỘT provider (thay cho conflicts hai chiều của v3)
  for (const [cap, ps] of provided)
    if (ps.length > 1 && ps.some((p) => p.exclusive))
      return err("CONFLICT", cap, ps.map((p) => p.by));

  // 2b. Ngoại lệ tool-level, kiểm CẢ HAI CHIỀU
  const ids = new Set(adapters.map(key));
  for (const a of adapters)
    for (const c of a.capabilities.conflicts ?? [])
      if (ids.has(c)) return err("CONFLICT", key(a), [c]);

  // 3. Requires: từng phần tử; anyOf cần ít nhất một; constraint semver phải khớp version của provider
  for (const a of adapters)
    for (const r of a.capabilities.requires) {
      const alts = "anyOf" in r ? r.anyOf : [r];
      const ok = alts.some((x) => (provided.get(x.id) ?? []).some((p) => satisfies(p.version, x.constraint ?? "*")));
      if (!ok)
        return "anyOf" in r
          ? err("MISSING_ANY_OF", key(a), alts.map((x) => x.id), a.capabilities.hint)
          : err(provided.has(r.id) ? "VERSION_MISMATCH" : "MISSING_CAPABILITY", key(a), r.id, a.capabilities.hint?.[r.id]);
    }

  // 4. Recommends: chỉ cảnh báo
  const warnings = adapters.flatMap((a) =>
    (a.capabilities.recommends ?? []).filter((c) => !provided.has(c)).map((c) => warn("RECOMMENDED_MISSING", key(a), c)));

  // 5. [v4.10] Chọn provider. Xem bảng thứ tự ưu tiên ngay dưới khối mã này.
  //    consumers(cap) = tập adapter THỪC SỰ cần cap (kể cả qua anyOf).
  //    satisfying(cap) = provider thoả constraint của MỊI consumer đó.
  const chosen = new Map<CapabilityId, string>();
  for (const [cap, ps] of provided) {
    const consumers = adapters.filter((a) => needs(a, cap));
    // D-10: capability không ai tiêu thụ ⇒ KHÔNG chọn, KHÔNG báo nhập nhằng.
    //       `chosen` thiếu khoá là trạng thái HỢP LỆ, `topoSort` phải chịu được.
    if (consumers.length === 0) continue;

    const satisfying = ps.filter((p) => consumers.every((c) => satisfiesFor(c, cap, p.version)));
    const pref = prefs.find((p) => p.capabilityId === cap);

    if (pref) {
      // Preference mồ côi (trỏ tới tool không có trong tổ hợp) là LỖI KHỞĐỘNG,
      // không phải một warning — `domain-config.diff.ts` phải xoá hàng đó trong
      // cùng transaction với việc tắt/đổi tool.
      if (!ps.some((x) => x.by === pref.providerToolId)) throw orphanPreference(cap, pref);
      // D-4': preference LÀ quyết định. Nếu nó không thoả consumer thì báo
      //       VERSION_MISMATCH NÊU TÊN nó — không im lặng chọn provider khác.
      if (!satisfying.some((x) => x.by === pref.providerToolId))
        return err("VERSION_MISMATCH", pref.providerToolId, cap);
      chosen.set(cap, pref.providerToolId);
      continue;
    }

    if (satisfying.length === 0) return err("VERSION_MISMATCH", cap, ps.map((p) => p.by));
    if (satisfying.length === 1) { chosen.set(cap, satisfying[0].by); continue; }
    // Liệt kê CHỈ provider thoả — đưa cả provider không thoả vào dropdown là mời
    // người dùng chọn một lựa chọn sẽ VERSION_MISMATCH ở bước 6.
    return err("AMBIGUOUS_PROVIDER", cap, satisfying.map((p) => p.by));
  }

  // 6. [v4.10] verifyChosen — consumer phải thoả constraint với provider ĐÃ CHỌN.
  //    Bước 3 chỉ hỏi "có provider nào thoả không"; bước này hỏi "cái đã chọn có thoả
  //    không". Thiếu nó thì Flagger `^2` bind vào Datadog 1.0.0 và validator trả `ok`.
  for (const a of adapters)
    for (const r of flatRequires(a)) {
      const picked = chosen.get(r.id);
      if (picked === undefined) continue;
      const v = provided.get(r.id)?.find((p) => p.by === picked)?.version;
      if (v !== undefined && !satisfies(v, r.constraint ?? "*"))
        return err("VERSION_MISMATCH", key(a), r.id);
    }

  // 7. Topological sort — nhà cung cấp deploy trước bên tiêu thụ; cluster-scoped trước namespace-scoped cùng bậc.
  //    Chu trình ⇒ lỗi cấu hình, không phải deadlock lúc chạy.
  const order = topoSort(adapters, chosen);
  if (!order) return err("CYCLIC_DEPENDENCY");

  return ok(order, warnings); // các adapter cùng bậc được deploy song song
}
```

**[v4.10] Thứ tự ưu tiên TƯỜNG MINH, và vì sao nó phải được viết ra:**

Bản v4.9 kiểm `exclusive` và `conflicts` ở bước 2, rồi đọc preference ở bước 5, trong khi
văn xuôi ở chỗ khác nói "preference là quyết định" **không điều kiện**. Hai câu đó mâu thuẫn
nhau ở đúng một ca: hai provider của một capability `exclusive` mà người dùng đã chọn một
trong hai. Chốt lại theo bản gốc của pseudo-code:

| Bước | Kiểm gì | Quan hệ với preference |
| --- | --- | --- |
| 1 | `conflicts` / `exclusive` | **ĐỘC LẬP** preference. Hai provider của một capability `exclusive` ⇒ `CONFLICT`, dù người dùng đã chọn một |
| 2 | `requires` / `anyOf` / semver | Chưa đọc preference |
| 3 | Chọn provider | Theo preference |
| 4 | `verifyChosen` | Consumer phải thoả constraint với provider **ĐÃ CHỌN** |

Lý lẽ cho thứ tự này: `exclusive` là một ràng buộc về **trạng thái cluster** (một cluster một
bên điều khiển traffic), còn preference là một lựa chọn về **dùng cái nào trong nhiều cái
hợp lệ**. Cho preference thắng `exclusive` nghĩa là một lựa chọn trên dropdown gỡ được một
ràng buộc an toàn — và hệ quả là hai controller cùng chia traffic trên một cluster.

**[v4.10] Thứ tự duyệt là CHÍNH TẮC, không phải thứ tự đầu vào.**

Pseudo-code `return err(...)` ở lỗi đầu tiên, và `selected` là một **danh sách không có
thứ tự có nghĩa** — nó phản ánh thứ tự người dùng bật tool. Hợp lại, hai điều đó làm
**lỗi báo về phụ thuộc thứ tự bật**: một tổ hợp có cả một adapter thiếu capability và
một adapter sai version sẽ báo `MISSING_CAPABILITY` hay `VERSION_MISMATCH` tùy người dùng
bật cái nào trước.

Người dùng thấy điều đó dưới dạng "bật lại theo thứ tự khác thì lỗi đổi" — một hành vi
không ai báo lỗi được vì không ai tái tạo được. Chốt: **mọi vòng duyệt adapter và
capability đều đi theo khoá đã SẮP** (`"<domainType>:<toolId>"` và `CapabilityId`). "Dừng ở
lỗi đầu tiên" giữ nguyên; chỉ có điều "đầu tiên" trở thành một khái niệm xác định.

Phát hiện bởi phép kiểm tính chất "kết quả bất biến theo hoán vị" ở P15. Đáng ghi lại:
bộ differential 2000 mẫu **không** thấy lỗi này, vì oracle được viết từ cùng bản tài liệu
nên nó sai giống hệt. Hai kỹ thuật bắt hai lớp lỗi khác nhau, và đó lý do cần cả hai.

**[v4.10] `exclusive` là ràng buộc cluster-scoped TUYỆT ĐỐI (D-5).** `CapabilityBinding` có
`environmentId?`, nên câu "chỉ một provider trong cluster" đọc được theo hai nghĩa: một provider
cho mỗi environment, hay một provider cho cả cluster. Chốt: **cả cluster**. Không chốt thì
resolver đúng ở mọi test đơn-environment và **sai âm thầm** khi có environment thứ hai — dạng
lỗi tệ nhất, vì nó xuất hiện ở khách hàng thứ hai chứ không ở CI.

**[v4.10] Capability không ai tiêu thụ (D-10).** Bản cũ phát `AMBIGUOUS_PROVIDER` cho **mọi**
capability có hơn một provider. Nhưng một capability không adapter nào `requires` thì không có
gì phải chọn: chặn một tổ hợp hoàn toàn hợp lệ và bắt người dùng bấm một dropdown vô
nghĩa. Hệ quả về kiểu: `chosen` **thiếu khoá** là trạng thái hợp lệ, và `topoSort` phải
chịu được — một hiện thực đọc `chosen.get(cap)!` sẽ vỡ ở đúng ca này.

**[v4.10] Preference mồ côi là lỗi khởi động, không phải warning.** Một hàng
`capability_preferences` trỏ tới tool đã tắt phải được `domain-config.diff.ts` xoá **trong cùng
transaction** với việc tắt/đổi tool. Hàng mồ côi còn lại là lỗi khởi động — chọn đường này
thay vì thêm một mã lỗi mới, vì thêm mã lỗi là đổi danh mục lỗi của cả hệ thống, còn bỏ
im lặng lựa chọn của người dùng thì là chính lỗi D-4' đang sửa.

**Kết quả validator trả về cho Portal** — thông báo có hành động cụ thể, không phải chuỗi lỗi chung chung:

| Mã lỗi | Ví dụ hiển thị trên UI |
| ------ | ---------------------- |
| `MISSING_CAPABILITY` | "Argo Rollouts cần `metrics.query`. Bật domain Monitoring." + nút **Bật Prometheus** |
| `MISSING_ANY_OF` | "Flagger cần một trong: Service Mesh (Istio, Linkerd) **hoặc** Ingress (NGINX, Traefik)." + hai nút |
| `VERSION_MISMATCH` | "Flagger cần `metrics.query` tương thích PromQL (^2). Datadog cung cấp 1.0.0. Chọn Prometheus/VictoriaMetrics cho canary, hoặc chuyển sang Argo Rollouts (hỗ trợ Datadog)." |
| `CONFLICT` | "Không thể bật đồng thời Flagger và Argo Rollouts — cả hai cùng cung cấp `traffic.control` (độc quyền)." |
| `AMBIGUOUS_PROVIDER` | "Cả Prometheus và VictoriaMetrics đều cung cấp `metrics.query`. Chọn nguồn dùng cho canary analysis." + dropdown (lưu vào `CapabilityPreference`) |
| `RECOMMENDED_MISSING` (warning) | "Flagger hoạt động tốt hơn khi có Tracing. Không bắt buộc." |
| `CYCLIC_DEPENDENCY` | Chỉ xảy ra khi khai báo adapter sai — hiện ở log dev, có test riêng chặn từ CI (I13) |

**Rebind khi provider đổi [v4]:** `domain-config.diff.ts` tính, cho mỗi capability mà provider đổi (swap tool hoặc đổi `CapabilityPreference`), tập **consumer** = adapter đang bật có `requires` capability đó. Job `DOMAIN_APPLY` sau khi provider mới `healthcheck` OK sẽ gọi `onDependencyChanged()` của từng consumer theo topo order với binding mới, rồi mới teardown provider cũ (§8.2 CASE 3). Không có bước này, đổi Prometheus sang VictoriaMetrics để Flagger trỏ vào endpoint đã chết.

**Lợi ích kép:** cùng một đồ thị vừa dùng để **chặn cấu hình sai**, vừa dùng để **sắp thứ tự deploy** (Prometheus trước Flagger; Registry trước CI/CD), **thứ tự teardown** (đảo ngược), và **tập consumer cần rebind**. Trong v2, thứ tự này nằm ngầm trong code orchestrator — thêm domain mới là phải sửa orchestrator, đúng thứ mà kiến trúc pluggable muốn tránh.

**[v4.10] `deploy()` là điểm vào DUY NHẤT mà bộ hợp đồng gọi (D-18).**

Hai chỗ của tài liệu từng nói hai điều khác nhau: mục này nói `SaaSAdapter` chỉ viết `configure()`, còn §13.2 lại gọi `deploy()` ở phép kiểm đầu tiên. Để nguyên thì **mọi** adapter họ SaaS đỏ ngay phép đầu, và nó đỏ vì một mâu thuẫn của tài liệu chứ không vì một lỗi của adapter.

Chốt: lớp nền `SaaSAdapter` hiện thực `deploy()` **bằng cách gọi** `configure()`, nên bộ hợp đồng có đúng một điểm vào cho cả hai họ, và ngữ nghĩa "cài vào cluster" với "cấu hình bên ngoài" vẫn tách bạch ở chỗ nó thuộc về: bên trong lớp nền.

#### Chỉ số "0 file" — bằng chứng định lượng của C2 [v4 viết lại]

Tuyên bố "kiến trúc pluggable" là thứ ai cũng nói được, nên C2 gắn nó với một con số đo bằng `git diff --stat`: **thêm một domain hoặc một tool mới phải sửa bao nhiêu file nằm ngoài thư mục của adapter đó?** Kỳ vọng là **0**. Muốn con số đó đúng *và* trung thực, phải trả lời được từng đường mà một adapter mới có thể rò rỉ ra ngoài thư mục của nó:

| Chỗ lõi thường phải biết về adapter mới | Cách UDP tránh |
| ---------------------------------------- | -------------- |
| File registry đăng ký adapter | **Auto-discovery lúc khởi động**: `fs.readdir` **hai tầng** trên `modules/<domainType>-adapter/<toolId>/` rồi `import()` động từng thư mục, kiểm bằng type guard là module có export đúng hình dạng `DomainAdapter`. Không dùng `import.meta.glob` vì đó là API của Vite, không có trong Node ESM. **[v4.10]** Đường dẫn ghi theo **cây thật** (`monitoring-adapter/prometheus-grafana/`): bản v4 ghi `modules/domain-adapter/<domain>/<tool>/`, một thư mục không tồn tại, nên cả job CI của I28 lẫn glob của lint đều trỏ vào chỗ trống — tức chúng xanh vì không có gì để kiểm |
| Orchestrator biết thứ tự deploy | Thứ tự sinh ra từ topological sort trên đồ thị capability (§5.3), không có danh sách cứng ở đâu |
| Validator biết ràng buộc của tool | Đọc `capabilities` khai ngay trong adapter |
| Zod schema của `tool_config` | `configSchema` là thuộc tính của adapter |
| Dropdown và catalog trên UI | UI dựng từ `GET /domains/catalog`, endpoint này trả về nội dung registry |
| **Enum `DomainType` trong DDL** | **[v4] Đây là đường rò cuối cùng và là lý do v3 không thể đạt 0.** Thêm domain mới vào enum Postgres là một migration, tức một file ngoài thư mục adapter. v4 thay enum bằng **bảng tham chiếu `domain_catalog`** với khóa ngoại từ `domain_configs.domain_type`, và bảng này được **đồng bộ từ bản khai nền tảng bằng danh tính owner** (job migrate, seed), còn lúc khởi động service kiểm registry khớp với nó (**[v4.12, Plan #64]**). Bản khai đó là một file ngoài thư mục adapter — đường rò thứ mười một, ngay dưới |
| Contract test | **[v4.10]** Bộ hợp đồng là **dữ liệu** (`DOMAIN_CONTRACT_CHECKS` ở `@udp/adapter-core/contract`), và mỗi adapter có một `contract.test.ts` **nằm cạnh nó** duyệt danh sách đó. Nhờ vậy adapter mới mang theo cả lời gọi bộ hợp đồng của chính nó, và không file nào ngoài thư mục adapter phải đổi — nhưng nó chỉ đúng khi `include` của vitest phủ thư mục adapter (đường rò thứ chín ngay dưới) |
| Seed và fixture | Adapter tự mang fixture của nó trong cùng thư mục |
| **[v4.10] `include` của vitest — đường rò thứ CHÍN (D-7)** | `services/core-backend/vitest.config.ts` từng khai `include: ["tests/**/*.test.ts"]`, nên một contract test đặt **trong thư mục adapter** không bao giờ chạy, và vitest không báo gì cả. Hậu quả không phải một test đỏ mà là một câu tuyên bố thành sai: I28 nói mọi adapter đều qua bộ hợp đồng, và với cấu hình cũ thì câu đó đúng chỉ khi ai đó nhớ đặt test vào đúng chỗ. Đã mở **một lần** cho cả quy ước thư mục (`src/modules/**/*.test.ts`), kèm một phép kiểm trong `design-lint` khẳng định hai mẫu còn nguyên — sửa cấu hình mỗi lần thêm adapter thì chính I28 lại phụ thuộc vào việc ai đó nhớ sửa một dòng |
| **[v4.10] Union `CapabilityId` — đường rò thứ MƯỜI (D-6)** | `CapabilityId` là union viết tay trong `@udp/shared-types`, nên một domain mới cần một capability **chưa có** phải sửa đúng một file ngoài thư mục adapter. Giữ union chứ không suy từ registry: suy từ registry làm mất kiểm kiểu lúc biên dịch ở cả `pd-controller` (nơi `metrics.query` và `traffic.control` được dùng như hằng), và mất nó là mất thứ đắt hơn con số 0. Nên **nói chính xác lại C2** thay vì che con số đi — xem phát biểu cuối mục |
| **[v4.12, Plan #64]** **Bản khai `DOMAIN_CATALOG_SEED` — đường rò thứ MƯỜI MỘT** | Một DOMAIN mới phải được khai trong `packages/config/src/domains.ts`: một nhánh của union `DomainType` và một hàng của bản khai catalog, cùng một file. Thiết kế v4 hứa registry tự đồng bộ bảng lúc khởi động; điều đó chưa từng thành mã, và không nên: ghi dữ liệu nền tảng lúc khởi động đòi role service có quyền ghi bảng nền tảng, trái ma trận writer §1.2 — catalog được ghi bằng owner ở job migrate. Giữ union `DomainType` vì cùng lý do với D-6: kiểm kiểu lúc biên dịch ở mọi chỗ rẽ nhánh theo domain. Lệch này có từ 24-25/09/2026 và chỉ được ghi ra ở Plan #64, khi lỗi CI buộc đọc lại đường ghi catalog. Nên **nói chính xác lại C2** một lần nữa |

**Vì sao bảng tham chiếu không phải là nới lỏng ràng buộc:** khóa ngoại chặn giá trị lạ đúng như enum, sai chính tả `domain_type` vẫn bị database từ chối. Khác biệt là ràng buộc được đặt đúng chỗ. Enum trong DDL là **bản sao thứ hai** của một danh sách mà registry vốn đã sở hữu, và là bản sao bắt con người nhớ đồng bộ tay. Với `domain_catalog`, bản khai `DOMAIN_CATALOG_SEED` là nguồn duy nhất của bảng, database cưỡng chế nó, và registry bị kiểm khớp với nó lúc khởi động (**[v4.12, Plan #64]**; câu cũ "registry là nguồn sự thật duy nhất" chưa từng đúng với mã — đường rò thứ mười một). Lựa chọn thay thế là đổi `domain_type` sang `VARCHAR` trần: con số cũng ra 0 nhưng **mất toàn vẹn ở tầng dữ liệu để lấy một con số đẹp**, và đó là thứ phản biện sẽ chỉ ra ngay.

**Từ một phép đo thành một bảo đảm [v4]:** báo cáo "chúng tôi thêm adapter và đo được 0" là khẳng định về *một lần thí nghiệm*. v4 nâng nó thành **bất biến I28 (§13.3) cưỡng chế bằng CI**: một job đọc `git diff --name-only` của commit thêm adapter và **fail build** nếu có file thay đổi nằm ngoài `modules/<domainType>-adapter/<toolId>/` (**[v4.10]** đường dẫn theo cây thật). Khác biệt là giữa *"tôi chạy một lần và ra 0"* và *"kiến trúc không thể thoái hóa quá 0"*. Bất biến này cũng trả lời trước phản biện "bạn ra 0 vì bạn biết mẹo": mẹo gì thì CI vẫn chặn, và adapter thứ ba của E1 do người ngoài nhóm viết chỉ từ tài liệu phải qua đúng cổng đó. **[v4.11, Plan #50]** Job đó là `i28` của `ci.yml` (§13.3 hàng I28, D-P38).

**[v4.10] C2 báo cáo HAI con số, không phải một (D-6).** Phát biểu "0 file" một mình là không trung thực với đường rò thứ mười, và một phản biện đọc `shared-types` sẽ thấy ngay. Nên:

| Thêm gì | File phải sửa ngoài thư mục adapter |
| ------- | ----------------------------------- |
| Một **TOOL** vào domain đã có (Datadog vào `MONITORING`) | **0** |
| Một **DOMAIN** dùng capability đã có | **1** — khai domain trong `packages/config/src/domains.ts` (đường rò thứ mười một, **[v4.12, Plan #64]**; bản trước ghi 0) |
| Một **DOMAIN** cần capability **chưa có** | **2** — khai domain như hàng trên, và thêm một nhánh vào union `CapabilityId` |

Hai con số khác 0 không phải một thất bại của kiến trúc: chúng là cái giá đã chọn để giữ kiểm kiểu lúc biên dịch và để dữ liệu nền tảng chỉ do owner ghi, và chúng được nói ra thành dòng trong bảng E1 thay vì bị làm tròn xuống 0. Khai báo domain đi trong một commit riêng TRƯỚC commit thêm adapter, nên commit adapter vẫn qua I28 với 0 file.

> Phát biểu cuối cùng của C2 vì vậy là (**[v4.12, Plan #64]**): **thêm một tool vào domain đã có không đòi hỏi sửa một dòng nào ngoài thư mục của adapter đó, và CI cưỡng chế điều đó (I28); một domain mới đòi hỏi đúng một file khai báo (`domains.ts`), cộng đúng một file nữa (`CapabilityId`) nếu nó cần capability chưa có — khai báo đi trong commit riêng trước commit adapter, và commit adapter vẫn qua I28 với 0 file.** Chỉ số báo cáo ở §14 E1.

### 5.4 MetricsProvider — trừu tượng hóa nguồn metrics [NEW: vá B10]

v2 ghi nhận vấn đề (*"Nếu developer chọn Datadog/New Relic thì UDP cần bridge layer"*) nhưng không thiết kế lời giải, trong khi Service 3 lại hardcode PromQL. Đây đúng là chỗ adapter pattern có giá trị nhất: **auto-rollback không được phép chỉ hoạt động khi người dùng chọn Prometheus.**

```typescript
interface MetricTarget {
  namespace: string;
  workloadName: string;
  /** SERVICE_LEVEL: so sánh theo version của pod */
  version?: string;
  /** FLAG_LEVEL: so sánh theo nhánh feature flag — nền tảng của C1 */
  flagKey?: string;
  variantKey?: string;
}

interface MetricSample {
  value: number;
  /** Truy vấn thực tế đã chạy — ghi vào RolloutEvent.metric_snapshot để tái lập được */
  query: string;
  windowSeconds: number;
  /** false khi nguồn metrics không trả đủ dữ liệu — KHÔNG được coi là 0 */
  hasData: boolean;
}

interface MetricsProvider {
  readonly providerId: string; // "prometheus", "datadog", "victoria-metrics"
  /** [v4] Version của capability metrics.query mà provider này thỏa (PromQL = 2.x, DQL = 1.x) */
  readonly capabilityVersion: string;
  /**
   * [v4.2] Độ trễ scrape của nguồn (giây) — settleGate ở §7.5 chỉ đo khi cửa sổ nằm trọn sau
   * last_step_at + window + scrapeLag. Đọc đồng bộ vì decide() là hàm thuần; Prometheus nạp
   * con số thật từ /api/v1/targets (scrape interval lớn nhất của target đang sống) lúc khởi
   * động và làm mới định kỳ (METRICS_PROVIDER.scrapeLagRefreshMs), mặc định 15 tới khi đọc được
   */
  readonly scrapeLagSeconds: number;

  errorRate(t: MetricTarget, windowSec: number): Promise<MetricSample>;
  latencyP99(t: MetricTarget, windowSec: number): Promise<MetricSample>;
  requestCount(t: MetricTarget, windowSec: number): Promise<MetricSample>;
  /** [v4] Số request lỗi tuyệt đối — cần cho minErrors và z-test (§7.4) */
  errorCount(t: MetricTarget, windowSec: number): Promise<MetricSample>;

  /** Business metric tùy biến — mở đường cho phần mở rộng ở §17 */
  custom(query: string, t: MetricTarget, windowSec: number): Promise<MetricSample>;

  /**
   * Kiểm tra nguồn metrics có sống và có dữ liệu cho target này không.
   * [v4.4] HAI PHA: không flagKey ⇒ theo WORKLOAD (S1 lúc tạo rollout); có flagKey ⇒ theo nhãn ff
   * của flag, không theo variant (S3 trước bậc đầu, SAU khi flag đã được track — hook chỉ gắn nhãn
   * cho flag đã track, §6.6). Kiểm LƯU LƯỢNG (`increase(...) > 0`), không chỉ series tồn tại.
   * Trả về scrapeIntervalSec để validator ép metric_window ≥ 4 × scrape.
   */
  probe(t: MetricTarget): Promise<AdapterResult<{ reachable: boolean; hasSeries: boolean; queryFailed: boolean; scrapeIntervalSec?: number; scrapeIntervalSource: "workload" | "global" | "assumed" }>>;
}

/** [v4] Package @udp/metrics-provider dùng chung: Service 1 gọi probe() khi tạo rollout, Service 3 gọi phần còn lại.
 *  Kết nối tới Prometheus trong cluster tenant đi qua API-server service proxy (ADR-06). */
```

| Quy tắc | Lý do |
| ------- | ----- |
| `hasData = false` **không bao giờ** được quy đổi thành `errorRate = 0` | Nếu Prometheus chết hoặc app ngừng expose metrics, coi như "không có lỗi" sẽ khiến canary tự promote lên 100% trong lúc hệ thống đang hỏng — đây là chế độ hỏng nguy hiểm nhất của canary tự động. Thiếu dữ liệu ⇒ `HOLD`, và `HOLD` liên tiếp quá `max_duration_seconds` ⇒ `FAILED` |
| `probe()` chạy **trước khi** bắt đầu rollout | Fail sớm: nếu app chưa expose metrics, báo ngay ở màn hình tạo rollout thay vì kẹt ở `HOLD` mãi mãi. **[v4.4]** Ở màn tạo chỉ kiểm được WORKLOAD (pha 1); nhãn `ff` được kiểm ở S3 trước bậc đầu (pha 2), có hạn chờ `labelWaitSeconds` |
| Truy vấn thực tế được lưu vào `RolloutEvent.metric_snapshot.query` | Người vận hành tái lập được đúng con số đã dẫn tới quyết định rollback |
| Adapter Monitoring `provides: ["metrics.query"]` **phải** đăng ký kèm một `MetricsProvider` có `capabilityVersion` khớp | Ràng buộc kiểm tra ở lúc khởi động registry, không phải lúc chạy rollout |
| [v4] `probe()` cho FLAG_LEVEL kiểm theo **flagKey**, không theo variant | Variant mới chưa có traffic; probe theo variant sẽ luôn thất bại với flag mới. **[v4.4]** Và chỉ SAU `track`: trước đó hook không gắn nhãn cho flag này, nên bản v4 (probe `ff` ở S1 trước `track`) không bao giờ thấy series và chặn MỌI rollout |
| [v4.4] Kiểm **lưu lượng**, không kiểm series tồn tại; phân biệt "không hỏi được" | Counter giữ series của rollout trước tới khi pod restart — "tồn tại" không chứng minh nhãn đang được sinh. Truy vấn hỏng (`queryFailed`) là việc của vận hành (503), không phải "chưa cài middleware" (422) |
| [v4.4] Scrape interval đo trên **chính series của workload** | `/api/v1/targets` cho số lớn nhất của MỌI target — một exporter 60s kéo cửa sổ tối thiểu của mọi rollout lên 240s; nguồn đo được ghi lại (`workload`/`global`/`assumed`) |

### 5.5 Danh mục Domain và Tool — Đầy đủ theo CNCF Landscape

> **Ghi chú phân loại:**
>
> - **Tier 1 — Core:** Bắt buộc để hệ thống hoạt động. Tự động enable khi provision.
> - **Tier 2 — Standard:** Phổ biến trong hầu hết production stack. Developer bật theo nhu cầu.
> - **Tier 3 — Advanced:** Dùng cho scale lớn hoặc compliance đặc biệt.

---

#### Container Runtime & Orchestration — Tier 1 Core

| Tool                     | Loại  | Chuẩn mở         | Ghi chú                                                          |
| ------------------------ | ----- | ---------------- | ---------------------------------------------------------------- |
| Kubernetes (EKS/GKE/AKS) | Heavy | —                | Provisioned bởi Cloud Adapter — không phải Domain Adapter        |
| containerd               | Light | OCI Runtime Spec | Container runtime mặc định của Kubernetes                        |
| Docker (build only)      | Light | OCI Image Spec   | Chỉ dùng để build image trong CI pipeline — không run production |

> **Lưu ý thiết kế:** Kubernetes và containerd là **infrastructure layer** được Cloud Adapter provision, không phải Domain Adapter bật/tắt. Domain Adapter build trên nền K8s đã có sẵn.

---

#### CI/CD — Tier 1 Core

| Tool           | Loại  | Chuẩn mở | Ghi chú                                            |
| -------------- | ----- | -------- | -------------------------------------------------- |
| GitHub Actions | Heavy | —        | Webhook-based, matrix build, marketplace ecosystem |
| GitLab CI      | Heavy | —        | Built-in registry, merge request pipeline          |
| Jenkins        | Heavy | —        | Self-hosted, plugin ecosystem rộng nhất            |
| CircleCI       | Heavy | —        | Cloud-native, orbs reusable config                 |
| Tekton         | Heavy | —        | K8s-native pipeline, CNCF graduated                |
| Drone CI       | Heavy | —        | Lightweight, container-based steps                 |

> **[v4.11, Plan #36, D-P27]** Sáu adapter hiện thực `CicdDomainAdapter` (§5.2), cả sáu `requires: registry.oci` (pipeline đẩy image tới ĐÚNG registry của binding, không đoán) và `provides: pipeline.trigger`. GitHub Actions, GitLab CI, CircleCI chạy ở nhà cung cấp — lớp nền mô tả, ConfigMap `udp-cicd-<tool>` (repo, registry, header chữ ký) là đích drift. Jenkins (`jenkins/jenkins`), Tekton (`tekton-pipeline`), Drone (`drone` + release đi kèm `drone-runner-kube`) đi họ Helm, cài vào `udp-system`. `renderPipelineTemplate` sinh pipeline Golden Path (§11) mà bước cuối dựng và ký thân webhook của UDP; luồng nhận webhook và áp image ở §8.3.

---

#### Container Registry — Tier 1 Core

| Tool                             | Loại  | Chuẩn mở     | Ghi chú                                                |
| -------------------------------- | ----- | ------------ | ------------------------------------------------------ |
| AWS ECR                          | Light | OCI Standard | Native AWS integration, IAM auth                       |
| GCP Artifact Registry            | Light | OCI Standard | Native GCP integration, vulnerability scanning         |
| Azure Container Registry         | Light | OCI Standard | Native Azure integration, geo-replication              |
| Docker Hub                       | Light | OCI Standard | Default public registry                                |
| GitHub Container Registry (GHCR) | Light | OCI Standard | Native GitHub Actions integration                      |
| Harbor                           | Light | OCI Standard | Self-hosted, CNCF graduated, RBAC + vulnerability scan |

> **Lưu ý thiết kế:** Container Registry là **prerequisite của CI/CD** — CI build image rồi push vào registry, K8s pull từ registry. Cần bật cùng CI/CD.
>
> **[v4.11, Plan #35]** Registry của cloud (ECR, Artifact Registry, ACR gắn AKS) kéo bằng **định danh của node** — token ECR hết hạn sau 12 giờ nên pull secret tĩnh là sai về bản chất. Registry cần khoá (Docker Hub, GHCR, Harbor, Artifactory, Nexus, GitHub Packages, ACR ngoài AKS) khai `pullCredential`; nền tảng gộp khoá của MỌI registry đang bật vào một Secret `udp-registry-pull` (dockerconfigjson) ở mỗi namespace environment — bootstrap tạo rỗng, `udp-tooling` chỉ `get/update/patch` đúng tên đó (§12.2, D-P26), tắt registry ⇒ về rỗng, drift so băm. Luồng deploy §8.3 luôn gắn `imagePullSecrets: [udp-registry-pull]`. Registry dịch vụ đi lớp nền thứ ba `RegistryAdapter` (không cài gì, ConfigMap mô tả là đích drift); Harbor, Artifactory, Nexus tự lưu trữ đi họ Helm.

---

#### Infrastructure IaC — Tier 1 Core

| Tool       | Loại  | Chuẩn mở | Ghi chú                                           |
| ---------- | ----- | -------- | ------------------------------------------------- |
| Terraform  | Heavy | —        | Declarative HCL, provider ecosystem lớn nhất      |
| Pulumi     | Heavy | —        | Dùng ngôn ngữ lập trình thật (TypeScript, Python) |
| Crossplane | Heavy | —        | K8s-native IaC, CNCF incubating                   |
| Ansible    | Heavy | —        | Agentless config management, procedural           |
| AWS ACK / GCP Config Connector / Azure Service Operator | Heavy | — | [v4] Operator cloud-native trong cluster, tương tự Crossplane nhưng theo từng cloud |

> **Lưu ý thiết kế (v4):** domain này gồm hai họ adapter khác bản chất. **Operator trong cluster** (Crossplane, ACK, Config Connector, ASO) là `HelmBasedAdapter` scope `cluster`, cung cấp capability `infra.provision` cho app tự khai báo tài nguyên cloud bằng CR. **Terraform / Pulumi / Ansible** không phải thứ "bật" trong cluster: adapter của chúng là `SaaSAdapter`-kiểu, sinh **bước pipeline** (`terraform plan/apply` với state backend do UDP cấu hình) cho CI/CD adapter đang bật, và cung cấp `infra.provision` theo cách khác. Helm không phải IaC — nó là cơ chế nội bộ của `HelmBasedAdapter`, bỏ khỏi danh mục.
>
> **[v4.11, Plan #37, D-P28] Hiện thực.** Bảy adapter, `provides: infra.provision@1` (mới) với `attributes.provider` và `mode` (`operator` | `pipeline`), không exclusive. **Operator:** Crossplane (provider "family" của Upbound cài qua `provider.packages` của chính chart), AWS ACK (ba controller S3 + RDS + DynamoDB, IRSA), GCP Config Connector (Google không phát hành Helm chart — bản ghi release khai `installer: "manifest-bundle"`, chế độ `cluster`, Workload Identity), Azure Service Operator v2 (Workload Identity, `crdPattern` theo nhóm dịch vụ đã chọn; cert-manager là release NỀN dùng chung — một định nghĩa cho mọi operator cần nó, áp trước, không gỡ khi tắt một domain). Ba operator của cloud xuất `cloud` — project dùng cloud khác ⇒ `CLOUD_MISMATCH` lúc kiểm/lưu domain và là lý do chặn provisioning. **Bước pipeline:** Terraform, Pulumi, Ansible xuất `pipelineSteps` (lớp nền bước pipeline trên lớp nền mô tả, `requires: pipeline.trigger`); CI/CD adapter đặt bước vào template theo pha. State do UDP cấu hình trên bucket của khách, khoá `udp/<project>/<environment>`, khoá ghi đồng thời của chính backend; mặc định chỉ `plan`/`preview`/`--check`.

---

#### GitOps — Tier 2 Standard

| Tool    | Loại  | Chuẩn mở | Ghi chú                                             |
| ------- | ----- | -------- | --------------------------------------------------- |
| Argo CD | Heavy | —        | CNCF graduated, UI đẹp, Application CRD             |
| Flux CD | Heavy | —        | CNCF graduated, GitOps toolkit, Flagger integration |

> **Quan hệ với Progressive Delivery:** Flux CD tích hợp tự nhiên với Flagger. Argo CD tích hợp với Argo Rollouts. Khi bật GitOps + Progressive Delivery, UDP chọn cặp phù hợp tự động.

---

#### Monitoring — Tier 2 Standard

| Tool                 | Loại  | Chuẩn mở      | Ghi chú                                                                      |
| -------------------- | ----- | ------------- | ---------------------------------------------------------------------------- |
| Prometheus + Grafana | Light | OpenTelemetry | CNCF graduated, self-hosted, `metrics.query@2` (PromQL) qua `PrometheusMetricsProvider` |
| Datadog              | Light | OpenTelemetry | SaaS, APM tích hợp, traces + metrics + logs                                  |
| New Relic            | Light | OpenTelemetry | SaaS, full-stack observability                                               |
| Dynatrace            | Light | OpenTelemetry | SaaS, AI-powered anomaly detection                                           |
| Grafana Cloud        | Light | OpenTelemetry | Managed Grafana + Mimir + Loki + Tempo                                       |
| Victoria Metrics     | Light | OpenTelemetry | High-performance Prometheus-compatible                                       |

> **Lưu ý thiết kế (v4):** không tool nào là "bắt buộc" cho auto-rollback. Mỗi adapter Monitoring `provides: metrics.query` **phải** đăng ký kèm một `MetricsProvider` (§5.4); Service 3 truy vấn qua interface đó. Prometheus/VictoriaMetrics/Grafana Cloud (Mimir) thỏa `metrics.query@2` (PromQL); Datadog/New Relic/Dynatrace thỏa `metrics.query@1` (ngôn ngữ riêng). Tool progressive delivery khai `constraint` để validator báo rõ khi không tương thích (ví dụ Flagger + Datadog).

---

#### Logging — Tier 2 Standard

| Tool                                          | Loại  | Chuẩn mở                  | Ghi chú                                                        |
| --------------------------------------------- | ----- | ------------------------- | -------------------------------------------------------------- |
| Loki + Grafana                                | Light | Fluentbit / OpenTelemetry | Tích hợp tự nhiên với Grafana stack                            |
| ELK Stack (Elasticsearch + Logstash + Kibana) | Light | Fluentbit                 | Full-featured search và analytics                              |
| OpenSearch                                    | Light | Fluentbit                 | Open-source fork của Elasticsearch                             |
| Splunk                                        | Light | Fluentbit / OpenTelemetry | Enterprise-grade, SIEM capable                                 |
| Datadog Logs                                  | Light | Fluentbit / OpenTelemetry | Unified với Datadog metrics và traces                          |
| Fluentd / Fluentbit                           | Light | —                         | Log forwarder/collector — component chung cho mọi logging tool |

> **[v4.11, Plan #32]** Bảy adapter, không sáu: "Fluentd / Fluentbit" là HAI tool (`fluent-bit` — DaemonSet nhẹ; `fluentd` — aggregator có buffer đĩa), cùng vai **forwarder**: `requires: logs.sink`, không `provides` gì, gửi log container tới sink của domain KHÁC (Datadog, New Relic, Dynatrace ở Monitoring) — mỗi domain một tool, và năm backend của Logging (Loki, ELK, OpenSearch, Splunk, Datadog Logs) tự mang bộ thu log của mình. `logs.sink@1` là hợp đồng dây: binding mang `attributes.protocol` (`loki`, `elasticsearch`, `opensearch`, `splunk-hec`, `datadog`, `newrelic`, `dynatrace`) và, khi cần xác thực, `secretName` + `secretKey` — TÊN một `Secret` trong `udp-system`, không bao giờ giá trị. Khác `traces.sink` (major = giao thức), consumer của log là forwarder đa giao thức nên giao thức nằm trong thuộc tính.

---

#### Tracing — Tier 2 Standard

| Tool            | Loại  | Chuẩn mở      | Ghi chú                                    |
| --------------- | ----- | ------------- | ------------------------------------------ |
| Jaeger          | Light | OpenTelemetry | CNCF graduated, distributed tracing        |
| Tempo (Grafana) | Light | OpenTelemetry | Tích hợp tự nhiên với Grafana + Loki stack |
| Zipkin          | Light | OpenTelemetry | Lightweight, Twitter-originated            |

> **Lưu ý thiết kế:** Tracing tách thành domain riêng (không gộp vào Monitoring) vì lifecycle khác nhau — traces cần instrumentation trong app code, metrics không cần.
>
> **[v4.11, Plan #31]** `traces.sink` dùng major làm GIAO THỨC dây, cùng cách `metrics.query` dùng major cho ngôn ngữ truy vấn: Jaeger và Tempo nhận OTLP (`1.0.0`), Zipkin nhận Zipkin v2 JSON (`2.0.0`). Consumer chỉ nói OTLP khai `constraint: "^1"` và validator báo `VERSION_MISMATCH` thay vì bind vào một endpoint trả 404 cho mọi span.

---

#### Service Mesh — Tier 2 Standard

| Tool           | Loại  | Chuẩn mở | Ghi chú                                             |
| -------------- | ----- | -------- | --------------------------------------------------- |
| Istio          | Heavy | —        | Feature-rich, Envoy-based, mTLS, traffic management |
| Linkerd        | Heavy | —        | Lightweight, CNCF graduated, Rust data plane        |
| Consul Connect | Heavy | —        | HashiCorp, service discovery tích hợp               |
| Kuma           | Heavy | —        | CNCF incubating, Envoy-based, multi-zone            |

> **Quan hệ với Progressive Delivery:** mesh cung cấp `mesh.traffic-split`, là một trong hai cách thỏa `anyOf` của Flagger và Argo Rollouts (§5.3). Cách còn lại là domain Ingress ngay dưới đây. Bật một trong hai là đủ.

---

#### Ingress — Tier 2 Standard [NEW v4: tách khỏi Service Mesh]

| Tool          | Loại  | Chuẩn mở        | Ghi chú                                                          |
| ------------- | ----- | --------------- | ---------------------------------------------------------------- |
| NGINX Ingress | Heavy | Ingress API     | Canary bằng annotation `nginx.ingress.kubernetes.io/canary-weight` |
| Traefik       | Heavy | Ingress + IngressRoute CRD | Weighted service qua `TraefikService`                   |

> **Vì sao tách khỏi Service Mesh [v4]:** hai domain này cung cấp hai capability **khác nhau về độ mịn** — `mesh.traffic-split` chia được tới từng phần trăm ở tầng L7 giữa các pod, còn `ingress.traffic-split` chỉ chia ở mép cluster và thô hơn. Gộp chung thì không biểu diễn được ràng buộc thật của Flagger và Argo Rollouts, vốn chấp nhận **một trong hai** (`anyOf`, §5.3). Gộp cũng buộc người dùng cài cả một service mesh chỉ để chạy canary, trong khi một ingress controller là đủ. Đây là lý do `INGRESS` là domain thứ 16.

> **Loại trừ lẫn nhau trên đường traffic:** bật cả mesh lẫn ingress là hợp lệ (chúng phục vụ hai tầng khác nhau), nhưng chỉ **một** bên được chọn làm nguồn `traffic.control` cho một rollout. ~~Khi cả hai cùng có mặt, validator trả `AMBIGUOUS_PROVIDER` và người dùng chọn, lưu vào `CapabilityPreference` (§5.3).~~ **[v4.11, Plan #33, D-P24]** Khi cả hai cùng có mặt, **mesh** điều khiển canary: `anyOf` của §5.3 (và oracle E8 viết trước từ đó) định nghĩa "một nhánh thoả là đủ", còn `CapabilityPreference` chọn provider cho MỘT capability chứ không chọn giữa hai capability — lời hứa cũ không có chỗ lưu. Mesh chia mịn tới từng phần trăm ở L7, nên luật tất định này không bao giờ chọn đường thô hơn. Binding `mesh.traffic-split` / `ingress.traffic-split` mang `attributes.provider` (`istio`, `linkerd`, `consul`, `kuma`, `nginx`, `traefik`) để controller chọn đúng router.

---

#### Secrets Management — Tier 2 Standard

| Tool                                | Loại  | Chuẩn mở       | Ghi chú                                          |
| ----------------------------------- | ----- | -------------- | ------------------------------------------------ |
| HashiCorp Vault                     | Light | K8s CSI Driver | Self-hosted, dynamic secrets, lease-based        |
| K8s Native Secrets + Sealed Secrets | Light | Native (controller) | Đơn giản nhất, phù hợp với GitOps. **Không** phải CSI driver (v3 ghi sai) |
| AWS Secrets Manager                 | Light | K8s CSI Driver | Native AWS, auto-rotation                        |
| GCP Secret Manager                  | Light | K8s CSI Driver | Native GCP, IAM integration                      |
| Azure Key Vault                     | Light | K8s CSI Driver | Native Azure, certificate management             |
| External Secrets Operator           | Light | K8s CSI Driver | K8s operator sync secrets từ bất kỳ provider nào |

> **[v4.11, Plan #34]** Binding `secrets.store@1` mang `attributes.provider` (`vault`, `sealed-secrets`, `external-secrets`, `aws`, `gcp`, `azure`) và định danh CÔNG KHAI (role ARN, service account, client id) — không bao giờ một khoá. Ba kho của cloud đi Secrets Store CSI Driver + provider của cloud, định danh qua workload identity (IRSA, GKE Workload Identity, Azure Workload Identity). Vault: adapter cài Raft + injector + CSI nhưng **không** giữ unseal key — init/unseal là việc của người vận hành.

---

#### Security Scanning — Tier 2 Standard

| Tool          | Loại  | Chuẩn mở | Ghi chú                                        |
| ------------- | ----- | -------- | ---------------------------------------------- |
| Trivy         | Heavy | —        | CNCF, all-in-one: container + IaC + SBOM + K8s |
| Snyk          | Heavy | —        | Developer-first, auto-fix PRs, SaaS            |
| Aqua Security | Heavy | —        | Enterprise runtime security + scanning         |
| Falco         | Heavy | —        | CNCF graduated, runtime threat detection       |
| Checkov       | Heavy | —        | IaC security scanning (Terraform, Helm, K8s)   |
| OWASP ZAP     | Heavy | —        | DAST — dynamic application security testing    |
| Grype         | Heavy | —        | Open-source vulnerability scanner (Anchore)    |

> **[v4.11, Plan #37, D-P28]** Bảy adapter, `provides: security.scan@1` (mới) với `attributes.kinds` (`image`, `iac`, `runtime`, `dast`, `dependencies`…), không exclusive. Trong cluster (họ Helm): Trivy (`trivy-operator`, bỏ qua `udp-system`/`kube-system`), Snyk (`snyk-monitor`, integration ID là bí mật), Aqua (`kube-enforcer`, token là bí mật), Falco (driver `modern_ebpf`, cảnh báo JSON ra stdout cho forwarder log). Trong CI (bước pipeline): Checkov quét IaC TRƯỚC khi dựng image, Grype quét đúng `$IMAGE_REF` SAU khi dựng (lỗ hổng ⇒ pipeline hỏng ⇒ không deploy), ZAP baseline trên URL của environment đích — quét bản ĐANG phục vụ vì deploy là bất đồng bộ.

---

#### Policy & Governance — Tier 2 Standard

| Tool           | Loại  | Chuẩn mở | Ghi chú                                                     |
| -------------- | ----- | -------- | ----------------------------------------------------------- |
| OPA Gatekeeper | Heavy | —        | CNCF graduated, K8s admission control, Rego policy language |
| Kyverno        | Heavy | —        | CNCF incubating, K8s-native policy, YAML-based              |

> **Mục đích trong UDP:** Enforce policy tự động khi provision — ví dụ: "không deploy container chạy root", "tất cả image phải scan Trivy trước". Bổ sung cho Security Scanning domain.
>
> **[v4.11, Plan #34]** Webhook của cả hai tool **miễn trừ `udp-system` và `kube-system`** (và **[v4.12, Plan #61]** `udp-build` — nơi pod build của CI trong cụm cần seccomp `Unconfined`): một policy "không chạy root" áp lên controller mà UDP cài là tự khoá đường cài đặt của chính nền tảng. Kyverno mặc định `Audit` — bật `Enforce` trên project đang chạy mà chưa audit là chặn deploy của khách không báo trước.
>
> **[v4.12, Plan #61 61d-3a] Miễn trừ đi bằng HAI đường, không còn một.** Câu trên trước đây nói miễn trừ nằm "ở tầng webhook (không phải từng policy)" — từ chart `kyverno-policies` 3.9.x điều đó không còn đúng. Chart ấy mặc định `policyType: ValidatingPolicy` (họ CEL mới, nhóm API `policies.kyverno.io`), và khoá `policyExclude` cũ **chỉ** áp dụng cho họ `ClusterPolicy` đã bị khai tử; họ mới miễn trừ bằng `vpolExclude.excludeNamespaces` ở **từng policy**. Nên UDP giữ cả hai: `namespaceSelector` của webhook engine (tầng webhook) **và** `vpolExclude` của bộ PSS (tầng policy). Và UDP ghim `policyType` **tường minh** thay vì dựa vào mặc định của chart — một lần chart đổi mặc định không được đổi họ policy mà UDP cài. Bẫy đã đóng: nâng chart mà quên đổi khoá thì ba namespace nền tảng mất quyền miễn trừ **trong im lặng**, và với `Enforce` thì pod của chính nền tảng bị chặn (`policy-adapter/kyverno/contract.test.ts` biến đúng lỗi đó thành một test đỏ).
>
> **[v4.12, Plan #61 61d-3c] Toạ độ chart của MỌI adapter nằm trong một bảng, và nó được canh hằng tuần.**
> `HELM_CHART_PINS` (`packages/config/src/helm-charts.ts`) giữ 71 toạ độ chart; adapter viết `chart:
> helmChart("kyverno")` thay vì một khối literal, và một cổng grep của design-lint khẳng định **không** tệp adapter
> nào còn khối `chart: { … }` ngoài vùng `upgradesFrom`. Ghim lịch sử của `upgradesFrom` ở lại trong adapter (nó
> thuộc lịch sử version của chính adapter đó, và `restoreTo` áp lại đúng toạ độ ấy), và được canh riêng bằng luật
> TỒN TẠI.
>
> Vì sao ghim rời khỏi tệp adapter: cổng `pnpm chart:check` phải đọc danh sách ghim trên runner CI, nơi **không có
> `.env`** — mà nạp registry adapter kéo theo `adapter-base/helm.ts` → gốc `@udp/config` → `env.ts`, và `env.ts`
> ném khi thiếu biến. 54 tệp dưới `modules/` import từ gốc đó và 9 tệp dùng chính `env`, nên không có bản sửa rẻ.
> Lối thứ hai (gắn toạ độ vào object adapter rồi tra lại lúc chạy) cũng vỡ: `createCicdAdapter` trả
> `{ ...spec.base }`, một object MỚI, nên mọi phép tra theo danh tính mất Jenkins, Tekton và Drone — và mất theo
> kiểu **fail open**.
>
> Cổng chạy ba luật trước khi hỏi "có bản vá chưa": `repo-gone` (repo không trả về `index.yaml` đọc được),
> `shape` (không bản nào cùng tiền tố/hậu tố/số thành phần — đây là cách ghim `raw 0.3.2` im lặng xanh trong khi
> repo phát hành `v0.3.2`), `broken` (ghim không còn trong index). Ba trạng thái đó **đỏ**; `chart-update` và
> `newer-line` chỉ vào bảng báo cáo — xem §16 để biết vì sao ngưỡng đỏ hẹp như vậy. Lượt chạy đầu tìm ra **tám**
> ghim không cài được: năm sửa xong, ba thành nợ có tên.

> **[v4.12, Plan #61 61d-3b] Policy chữ ký image (AC-12) — và đường nó đi vào cụm.** Project đã bật ký image
> (QĐ-14) nhận thêm **một** `ImageValidatingPolicy` tên `udp-require-signed-images`
> (`policies.kyverno.io/v1beta1` — version LƯU TRỮ của CRD; `v1alpha1` đã `deprecated`). Nó không đi bằng một lời
> ghi CR của `udp-tooling`: `cluster/bootstrap.ts` **không** cấp quyền nào trên nhóm `policies.kyverno.io`, và
> bootstrap chỉ chạy lúc PROVISION hay lúc thêm environment nên một quyền mới cũng không tới được cụm đang chạy.
> Policy đi đúng đường mà mọi đối tượng khác của họ Helm đi (D-P25: cơ chế cài là `helm upgrade --install`): nó là
> **giá trị** `customPolicies` của release `kyverno-policies`. Hệ quả: không RBAC mới, không bootstrap lại, và
> trôi/hạ về/teardown dùng lại nguyên máy móc của lớp nền.
>
> Bảy quyết định của hình policy, mỗi cái đóng một chế độ hỏng đã kiểm được ở nguồn:
>
> 1. `cosign.ctlog.insecureIgnoreTlog` + `insecureIgnoreSCT`: chữ ký của UDP **không** có bản ghi minh bạch
>    (`SIGNING_CONFIG_JSON` không khai Fulcio/Rekor/TSA — QĐ-14 giữ tên và digest của image riêng tư ngoài sổ công
>    khai). Thiếu hai cờ này thì mọi image của mọi project đều "không xác minh được".
> 2. `credentials.secrets: ["udp-registry-pull"]` ở **namespace của Kyverno**: Kyverno đọc Secret bằng lister của
>    chính nó với namespace của nó làm mặc định, nên bản ở namespace environment policy không thấy (§12.2).
> 3. Ba glob `<repo>`, `<repo>:*`, `<repo>@*` thay vì một glob `*`: image **không khớp** bị loại khỏi `images.*` và
>    policy cho qua, nên thiếu dạng trần (`:latest` ngầm) là một đường lách; còn một glob `*` sẽ đòi chữ ký ở image
>    nền (istio, Flagger, exporter) và chặn chính nền tảng.
> 4. `cosign.annotations: { dev.udp.project: <slug> }`: annotation ĐƯỢC KÝ mà pipeline đóng vào payload. Thiếu nó
>    thì một chữ ký hợp lệ của project **khác** trên cùng registry cũng được nhận.
> 5. `resources: ["pods", "pods/ephemeralcontainers"]`: engine CEL dựng quy tắc webhook đúng y theo `resourceRules`
>    và **không** tự nới một match `pods` sang subresource đó (kyverno#16275), nên thiếu nó thì `kubectl debug` là
>    một đường đưa image chưa ký vào pod.
> 6. `validationConfigurations.mutateDigest: false` khai tường minh: mặc định của CRD là `true`, tức Kyverno sẽ
>    **sửa** `image` của pod thành dạng digest — ngay ở chế độ Audit — và với Flux/Argo đối chiếu Git đó là trôi
>    vĩnh viễn.
> 7. `autogen.podControllers.controllers: []` (tắt): để mặc định thì Kyverno sinh thêm policy cho
>    Deployment/StatefulSet/DaemonSet/Job/CronJob/ReplicaSet — **không** có `Rollout` của Argo lẫn `Canary` của
>    Flagger, đúng những thứ UDP dùng để triển khai. Quy tắc ở tầng `pods` phủ đủ (mọi pod đều qua nó), nên autogen
>    chỉ thêm một lượt kiểm thứ hai cho cùng một image.
>
> **Đợt này ship `validationActions: [Audit]`, KHÔNG `Deny`** — xem §16. Hình
> policy được kiểm bằng một phép đo chạy lại được: tải chính file CRD của tag Kyverno đang ghim rồi kiểm policy sinh từ mã
> sản phẩm theo `openAPIV3Schema` của nó (`pnpm --filter @udp/core-backend measure:kyverno-crd`, kết quả trong
> `docs/measurements`). Hành vi lúc chạy đã đo riêng trên cụm có registry thật (`kyverno-admission-real`, đạt
> 06/12/2026 trên Kyverno 1.19.2: sáu ô + CT-2); `Deny` chờ `validationActions` thành cấu hình của project.

---

#### Database Operators — Tier 2 Standard

| Tool                                | Loại  | Chuẩn mở | Ghi chú                                            |
| ----------------------------------- | ----- | -------- | -------------------------------------------------- |
| CloudNativePG (PostgreSQL Operator) | Heavy | —        | CNCF sandbox, production-grade PostgreSQL trên K8s |
| MongoDB Operator                    | Heavy | —        | Official MongoDB operator, replica set tự động     |
| MySQL Operator                      | Heavy | —        | Oracle official operator                           |
| Redis Operator                      | Heavy | —        | Redis Cluster trên K8s                             |
| Cassandra Operator (K8ssandra)      | Heavy | —        | Apache Cassandra trên K8s                          |
| Minio Operator                      | Heavy | —        | S3-compatible object storage trên K8s              |

> **[v4.11, Plan #38, D-P29] Hiện thực.** Operator cài bằng chart CHÍNH THỨC một lần ở `udp-system` (CloudNativePG, MongoDB Community Operator, MySQL Operator của Oracle, Redis Operator của OT-Container-Kit, `k8ssandra-operator` cùng cert-manager nền dùng chung, MinIO Operator); mỗi environment một instance trong namespace của nó — chart `raw` mang CR của operator viết rõ trong mã (`Cluster`, `MongoDBCommunity`, `InnoDBCluster`, `RedisReplication`, `K8ssandraCluster`, `Tenant`), bản ghi release ở `udp-system` với `targetNamespace`. Production có HA (số bản sao cấu hình), env khác một bản. `db.instance@1` (MinIO: `object.store@1`, capability mới) là binding THEO environment: endpoint DNS trong namespace env, TÊN Secret đăng nhập. Mật khẩu: operator tự sinh (CloudNativePG, K8ssandra) hay suy mỗi env bằng HMAC từ một bí mật cấu hình, tới chart qua `secretValuesFrom`. Quota: `maxDatabases ≥ số environment`, dung lượng × mọi bản sao ≤ `maxStorageGb`, chặn trước khi ghi.

---

#### Progressive Delivery — Tier 2 Standard

| Tool          | Loại  | Chuẩn mở | Ghi chú                                      |
| ------------- | ----- | -------- | -------------------------------------------- |
| Flagger       | Heavy | —        | CNCF, tích hợp Istio/Linkerd, metrics-driven |
| Argo Rollouts | Heavy | —        | K8s controller, step-based, tích hợp Argo CD |
| Spinnaker     | Heavy | —        | Netflix-originated, multi-cloud CD           |

---

#### Cost Management — Tier 3 Advanced

| Tool     | Loại  | Chuẩn mở      | Ghi chú                                               |
| -------- | ----- | ------------- | ----------------------------------------------------- |
| OpenCost | Light | OpenCost Spec | CNCF sandbox, real-time K8s cost breakdown            |
| Kubecost | Light | OpenCost Spec | Built on OpenCost, enterprise features, multi-cluster |

> **Mục đích trong UDP:** Hiển thị estimated cost per project trong Portal. Developer thấy resource consumption của mình. Align với hướng phát triển tương lai "Cost estimation".
>
> **[v4.11, Plan #38]** OpenCost và Kubecost (`cost-analyzer`, tắt Prometheus đi kèm) `requires: metrics.query ^2` — đọc PromQL của Monitoring, nguồn không nói PromQL bị chặn lúc lưu; `cost.query@1` exclusive, binding mang namespace/service/cổng/đường API. `GET /projects/:id/cost?days=` (MAINTAINER) hỏi `/allocation` qua `ClusterAccess.proxyService`, gom theo namespace ⇒ environment; Portal: thẻ "Chi phí thực tế" ở trang Hạ tầng. Đây là số ĐO được, khác ước tính của bước xem trước (§4.4).

---

#### Artifact & Package Registry — Tier 3 Advanced

| Tool              | Loại  | Chuẩn mở     | Ghi chú                                                 |
| ----------------- | ----- | ------------ | ------------------------------------------------------- |
| JFrog Artifactory | Light | OCI Standard | Universal artifact management: npm, Maven, Docker, Helm |
| Nexus Repository  | Light | OCI Standard | Self-hosted, multi-format                               |
| GitHub Packages   | Light | OCI Standard | Native GitHub integration                               |

> **[v4.11, Plan #35]** Ba tool cung cấp HAI capability: `packages.store` (mới — `attributes.formats` nói định dạng: npm, Maven, PyPI…) và `registry.oci` (cả ba phục vụ được image OCI). Có cả registry này lẫn một Container Registry mà một consumer đòi `registry.oci` ⇒ `AMBIGUOUS_PROVIDER`, người dùng chọn qua `CapabilityPreference`.

---

#### Feature Flag — Built-in — Tier 1 Core

| Tool                              | Loại | Chuẩn mở         | Ghi chú                                           |
| --------------------------------- | ---- | ---------------- | ------------------------------------------------- |
| UDP Feature Flag Service (tự xây) | —    | OpenFeature CNCF | Core contribution của đề tài — không phải adapter |

---

### Tổng hợp domain theo Tier

| Domain                               | Tier     | Loại Adapter  | Scope trong khóa luận      |
| ------------------------------------ | -------- | ------------- | -------------------------- |
| Container Runtime (K8s + containerd) | Core     | Cloud Adapter | Provisioned tự động        |
| Container Registry                   | Core     | Light         | Bắt buộc implement         |
| CI/CD                                | Core     | Heavy         | Bắt buộc implement         |
| Infrastructure IaC                   | Core     | Heavy         | Bắt buộc implement         |
| Feature Flag                         | Core     | Built-in      | Đóng góp chính             |
| Progressive Delivery                 | Standard | Heavy         | Đóng góp chính             |
| Monitoring                           | Standard | Light         | Bắt buộc implement         |
| Logging                              | Standard | Light         | Bắt buộc implement         |
| Tracing                              | Standard | Light         | Bắt buộc implement         |
| GitOps                               | Standard | Heavy         | Bắt buộc implement         |
| Service Mesh                         | Standard | Heavy         | Bắt buộc implement         |
| Ingress                              | Standard | Heavy         | Bắt buộc implement         |
| Secrets Management                   | Standard | Light         | Bắt buộc implement         |
| Security Scanning                    | Standard | Heavy         | Bắt buộc implement         |
| Policy & Governance                  | Standard | Heavy         | Bắt buộc implement         |
| Database Operators                   | Standard | Heavy         | Bắt buộc implement         |
| Cost Management                      | Advanced | Light         | Hướng phát triển tương lai |
| Artifact Registry                    | Advanced | Light         | Hướng phát triển tương lai |

> **Đếm cho đúng, một lần, để mọi chỗ khác trích dẫn [v4]:** bảng trên có 18 dòng, trong đó **Container Runtime** do Cloud Adapter provision (không phải Domain Adapter) và **Feature Flag** là service built-in không thể thay thế. Vậy số **Domain Adapter là 16**, đúng bằng số giá trị của `DomainType` (§5.2) và số hàng trong `DomainCatalog` (§2.2). Mọi con số domain ở §1.1, §2.1, §2.2 và §3.1 phải trích từ đây; v3 từng ghi ba con số khác nhau ở ba chỗ.

---

## 6. Feature Flag Service Design

### 6.1 OpenFeature Provider Pattern

```typescript
// App của developer — khởi tạo 1 lần khi app start
import { OpenFeature } from "@openfeature/server-sdk";
import { UDPFeatureFlagProvider } from "udp-openfeature";
import { SpanHook, MetricsHook } from "@openfeature/open-telemetry-hooks";

// [v4.7] NÉM khi quá initTimeoutMs (10s) hoặc khoá bị từ chối — bọc try/catch (§11):
// app vẫn chạy với default trong code, provider thử nền và phát READY khi có snapshot
await OpenFeature.setProviderAndWait(
  new UDPFeatureFlagProvider({
    host: "https://flags.udp.local",
    // [NEW] SDK key thay cho projectId — key đã mang sẵn project + environment
    sdkKey: process.env.UDP_SDK_KEY, // "udp_sk_live_a1b2c3..."
  }),
);

// Hook chính thức của OpenFeature cho span/counter ([v4.7] bản 1.0: SpanHook thay TracingHook).
// UDPRequestLabelHook (gắn nhãn variant vào metric HTTP, nền tảng của C1, §6.6) do provider TỰ gắn
OpenFeature.addHooks(new SpanHook(), new MetricsHook());

const client = OpenFeature.getClient();

// Cách gọi thông thường — latency < 1ms (local evaluation)
const isDarkMode = await client.getBooleanValue("dark-mode", false, {
  targetingKey: "user-123", // chuẩn OpenFeature
  plan: "premium",
  country: "VN",
});

// Khi cần biết vì sao — dùng cho debug và cho Portal "Test evaluation"
const details = await client.getBooleanDetails("dark-mode", false, ctx);
// → { value: true, variant: "on", reason: "TARGETING_MATCH",
//     flagMetadata: { ruleId: "..." } }   // [v4.7] rolloutId không có trên dây; thêm stale/archived khi đúng
```

**Tuân thủ `ResolutionDetails` [vá B7]:** v2 trả về giá trị thô. OpenFeature quy định provider phải trả `{ value, variant, reason, errorCode?, flagMetadata? }`. Ba lý do đây không phải chi tiết hình thức:

| Trường | Vì sao bắt buộc |
| ------ | --------------- |
| `variant` | Không có nó thì **không gắn nhãn metrics theo nhánh flag được** ⇒ không làm được auto-rollback ở tầng flag (C1) |
| `reason` | Người vận hành phải trả lời được "vì sao user này thấy tính năng": `TARGETING_MATCH` / `SPLIT` / `DEFAULT` / `DISABLED` / `STALE` / `ERROR` |
| `errorCode` | Phân biệt "flag không tồn tại" (`FLAG_NOT_FOUND`) với "sai kiểu" (`TYPE_MISMATCH`) với "provider chưa sẵn sàng" (`PROVIDER_NOT_READY`) — cả ba đều trả default value nhưng ý nghĩa vận hành hoàn toàn khác |

**Union của `reason` — chốt một lần cho toàn tài liệu [v4]:**

Trước v4, `reason` được liệt kê ở **ba chỗ với ba tập giá trị khác nhau**: bảng trên có `STALE`, thuật toán §6.5 không có `STALE` mà cũng không có `STATIC`, còn `OfrepBulkEvaluateResponse` ở §9 lại có `STATIC`. Bất biến **I26** đòi local evaluation và OFREP trả `ResolutionDetails` *"giống hệt từng trường, gồm cả `reason`"* — nhưng không có định nghĩa nào để so, nên I26 không viết được thành test.

Chốt theo **đúng union của chuẩn OpenFeature**, vì đó là thứ mọi client SDK đã hiểu sẵn:

```typescript
type ResolutionReason =
  | "STATIC"            // [v4.6] lõi KHÔNG phát; chỉ có trên dây OFREP (DEFAULT ⇒ STATIC)
  | "DEFAULT"           // Không rule nào khớp ⇒ default (env và flag đã gộp lúc dựng snapshot)
  | "TARGETING_MATCH"   // Một rule khớp và phục vụ MỘT variant
  | "SPLIT"             // Một rule khớp và phục vụ theo PHÂN PHỐI (§6.4)
  | "CACHED"            // Lấy từ cache mà không đánh giá lại
  | "DISABLED"          // Flag tắt ở environment này, hoặc đã ARCHIVED
  | "STALE"             // Cache quá hạn nhưng vẫn dùng (fail-static)
  | "ERROR";            // Kèm errorCode
```

**UDP phát ra tập con nào:** evaluator ở §6.5 chỉ dùng `TARGETING_MATCH`, `SPLIT`, `DEFAULT`, `DISABLED`, `ERROR`. Ba giá trị còn lại không phải của evaluator, và **[v4.7]** provider UDP cũng không phát chúng: `STATIC` chỉ có trên dây OFREP (DEFAULT ⇒ STATIC), `CACHED` không dùng (provider luôn đánh giá lại trên cache), còn trạng thái cũ đi bằng `flagMetadata.stale` (xem lưu ý dưới) và sự kiện `PROVIDER_STALE`.

**Vì sao khai cả tám thay vì chỉ năm:** kiểu phải tương thích với `ResolutionDetails` của `@openfeature/server-sdk`, nếu không `UDPFeatureFlagProvider` không cài được interface của SDK. Khai hẹp hơn chuẩn là tự tạo ra một lần ép kiểu ở ranh giới.

> **Lưu ý về `STALE`:** §6.5 cố ý **không** phát `reason: "STALE"` mà đặt `flagMetadata.stale = true` và giữ nguyên `reason` thật của lần đánh giá. Lý do: người vận hành cần biết *vì sao user thấy tính năng* **và** *dữ liệu có cũ không* — gộp hai câu hỏi vào một trường thì mất một câu. Đây là sai lệch có chủ ý so với cách dùng thông thường, và I26 phải kiểm đúng hành vi này.

**Vòng đời provider theo spec OpenFeature [v4]** — v3 chỉ nói tới `ResolutionDetails`; spec còn yêu cầu:

| Yêu cầu spec | UDP provider làm gì |
| ------------ | ------------------- |
| `initialize(context)` (Req 2.4) | Tải snapshot đầu tiên; `OpenFeature.setProviderAndWait()` chờ tới khi có snapshot. Trước đó mọi eval trả `PROVIDER_NOT_READY` **[v4.7]** Chờ tối đa `initTimeoutMs` (10 giây) rồi NÉM — SDK phát ERROR, app vẫn chạy với default; provider tiếp tục thử nền và tự phát READY khi có. 401 lúc init ném ngay, không chờ hết hạn |
| `shutdown()` (Req 2.5) | Đóng SSE, huỷ mọi request đang chờ, không phát event nào sau đó. **[v4.9]** `onClose()` gửi nốt báo cáo cuối khi còn số đếm, trong hạn `SDK_STATS.report.shutdownFlushTimeoutMs` (2 giây) và KHÔNG bao giờ ném |
| Event `PROVIDER_READY` / `PROVIDER_ERROR` / `PROVIDER_CONFIGURATION_CHANGED` (Req 5.1.1) | **[v4.7]** READY/ERROR của init do SDK tự phát theo kết quả `initialize()`; provider chỉ phát SAU init: CONFIGURATION_CHANGED khi NỘI DUNG cache đổi (`flagsChanged` = key có entry thật sự đổi; `flagAbsent` của flag vốn vắng hay chỉ đổi `trackedFlags` thì không phát), ERROR khi khoá bị từ chối (401 — vẫn phục vụ cache cuối, thử lại `/sdk/config` mỗi chu kỳ polling), READY khi được lại. 3 lần SSE hỏng KHÔNG phải ERROR: DEGRADED là trạng thái nội bộ, polling vẫn cho dữ liệu đúng. Không bao giờ FATAL — FATAL làm SDK trả default, phá fail-static. Trạng thái chỉ phát khi THẬT SỰ đổi (không bao giờ READY hai lần liền); đang ERROR vì khoá bị từ chối thì không phát STALE chồng lên. Khoá bị từ chối = 401 hoặc 403 |
| Event `PROVIDER_STALE` | Phát khi mất SSE **và** polling fallback cũng thất bại quá `staleAfterSeconds` (mặc định 300). Eval vẫn trả cache cuối cùng nhưng `flagMetadata.stale = true` (fail-static). **[v4.7]** Đo từ lần XÁC NHẬN tươi cuối (mọi byte của stream kể cả nhịp tim, hoặc 200/304 của poll); READY khi tươi lại. `staleAfterSeconds` phải lớn hơn cả thời hạn nhịp tim (2,5 × 20 giây) lẫn `pollingIntervalMs` — nhỏ hơn thì kết nối khoẻ vẫn nhảy STALE/READY giữa hai lần xác nhận, nên provider ném `RangeError` ngay lúc dựng |
| Kiểu `object` | `JSON` của UDP ánh xạ sang `resolveObjectValue`; `NUMBER` phục vụ cả `resolveNumberValue` (int và float) |
| Provider web (CLIENT key) | Là **OFREP provider** chuẩn của OpenFeature (`@openfeature/ofrep-web-provider` cấu hình `baseUrl` + header key) — UDP không cần viết SDK trình duyệt riêng |

### 6.2 Xác thực SDK và hai chế độ đánh giá [vá B1 — ADR-03; v4: OFREP cho CLIENT key]

```mermaid
sequenceDiagram
    participant APP as SDK (SERVER key)
    participant WEB as SDK web/mobile (CLIENT key)
    participant GUARD as sdk-key.guard
    participant DB as PostgreSQL
    participant EVAL as evaluator (chung)

    Note over APP,EVAL: SERVER key — local evaluation
    APP->>GUARD: GET /sdk/config<br/>Authorization: Bearer udp_sk_prod_a1b2...
    GUARD->>GUARD: sha256(key) → key_hash
    GUARD->>DB: SELECT SdkKey WHERE key_hash = ? AND revoked_at IS NULL
    alt Key không tồn tại hoặc đã thu hồi
        GUARD-->>APP: 401 Unauthorized
    else Key hợp lệ, key_type = SERVER
        DB-->>GUARD: { environment_id, project_id, key_type: SERVER }
        Note over GUARD: Rate limit theo key<br/>[v4.9] Cập nhật last_used_at bắn-và-quên, throttle bằng WHERE nên đúng cả giữa các replica (SDK_KEY.lastUsedThrottleMs)
        GUARD-->>APP: 200 snapshot đầy đủ (flags, rules, segments) + ETag: configVersion
        Note over APP: Cache in-process, evaluate tại chỗ < 1ms<br/>GET /sdk/stream nhận delta
    end

    Note over WEB,EVAL: CLIENT key — remote evaluation (OFREP)
    WEB->>GUARD: POST /ofrep/v1/evaluate/flags<br/>Authorization: Bearer udp_ck_prod_...<br/>{ context: { targetingKey, plan, country } }
    GUARD->>DB: SELECT SdkKey ... key_type = CLIENT
    Note over GUARD: [v4.6] Rate limit theo IP rồi theo (key, IP)<br/>Cache kết quả theo (env, configVersion, hash(context))
    GUARD->>EVAL: evaluateAll(environment, context)
    EVAL-->>WEB: 200 { flags: [{ key, value, variant, reason }...], metadata: { configVersion } }<br/>ETag: hash(env, configVersion, context) [v4.6]
    Note over WEB: Không có rule nào trong response<br/>GET /sdk/stream?mode=notify&key=... chỉ báo "đã đổi"
```

**Nguyên tắc bất biến:** `projectId` **không bao giờ** là tham số quyết định quyền truy cập. Environment và project được suy ra **từ key**, không từ tham số do client gửi lên. Nhờ vậy không tồn tại lỗ hổng "đổi projectId trong query string để đọc dữ liệu project khác".

**Vì sao CLIENT key không nhận rule nữa (v4):** v3 gửi rule "đã lược PII" (hash userId, bỏ rule `sensitive`). Bốn lý do cách đó không đứng vững — xem ADR-03: salt public nên hash bị dictionary attack; segment không được lược; delta SSE không được lược; và bỏ rule làm **đổi rule nào khớp tiếp theo**, tức là sai kết quả chứ không chỉ "có thể khác". Cách của mọi hệ tham chiếu (LaunchDarkly, Unleash Edge, flagd web) là evaluate phía server cho client SDK. UDP làm theo, bằng chuẩn **OFREP** của chính OpenFeature nên client dùng được provider có sẵn.

**Một evaluator, hai đường vào:**

| | SERVER (local) | CLIENT (OFREP) |
| - | -------------- | -------------- |
| Ai chạy `evaluateFlag()` (§6.5) | SDK trong app | Service 2 |
| Dữ liệu vào | Snapshot + delta (SSE) | Evaluation context của một người dùng |
| Đầu ra | `Evaluation` của lõi, provider điền `codeDefault` | `Evaluation` **giống hệt** cho cùng context, trên dây OFREP (DEFAULT ⇒ `STATIC`, DISABLED không `value`) — cùng code, cùng hash, cùng salt [v4.6] |
| Độ trễ | < 1ms — **[v4.6] đo được: lõi p50 1–2,6 µs, p99 ≤ 6 µs (số nền E3)** | 1 RTT — có thể bulk-evaluate mọi flag một lần lúc tải trang; độ trễ OFREP đo ở E3 (#22) |
| Khi mất kết nối | Fail-static: dùng cache cuối | OFREP provider giữ kết quả cuối; `PROVIDER_STALE` |
| Thu hồi key | Request kế tiếp 401; stream SSE đang mở không nhận thêm dữ liệu (khoá được kiểm trước mỗi lần đẩy) và **[v4.9]** bị đóng NGAY khi replica thấy `sdkkey.revoked` (≤ 1 vòng poll); lưới kiểm 5 giây vẫn còn, cho trường hợp database không đọc được [v4.1] | Request kế tiếp 401 |

> **Đánh đổi được ghi nhận:** CLIENT key có thêm một RTT lúc khởi động và phụ thuộc Service 2 sống để đánh giá lại khi context đổi. Đây là đánh đổi mà mọi hệ feature flag đều chọn cho trình duyệt, vì cái giá ngược lại là rò dữ liệu cá nhân của người dùng cuối.

**Hợp đồng OFREP [v4.6]** (openapi của open-feature/protocol):

| Tình huống | Bulk `POST /ofrep/v1/evaluate/flags` | Single `POST …/flags/{key}` |
| ---------- | ------------------------------------ | --------------------------- |
| Thành công | 200 `{ flags: [...], metadata: { configVersion } }` + ETag; `If-None-Match` khớp ⇒ 304 | 200 `{ key, reason, value?, variant? }` |
| Flag DRAFT hoặc không có | vắng khỏi `flags` | 404 `{ key, errorCode: FLAG_NOT_FOUND }` |
| Flag lưu trữ | `{ key, reason: DISABLED, metadata: { archived: true } }` | như bulk |
| Cấu hình hỏng (lõi ERROR) | phần tử `{ key, errorCode: GENERAL }` | 400 `{ key, errorCode: GENERAL }` |
| Body hỏng / vượt trần (16 KB, 50 thuộc tính, chuỗi 1 024) | 400 `{ errorCode: PARSE_ERROR \| INVALID_CONTEXT }` | 400 `{ key, errorCode }` |
| Thiếu/sai khoá, khoá SERVER | 401 | 401 |

`targetingKey` vắng ⇒ đánh giá như người vô danh (không 400 — cùng luật đường local, §6.4). Response không mang `ruleId` hay id environment (I11). CORS chỉ cho `/ofrep/*`: `Allow-Origin: *`, không credential.

### 6.3 Local Evaluation với SSE Push — có bảo đảm tin cậy [vá B9]

```mermaid
sequenceDiagram
    participant APP as Developer App (SDK)
    participant S2A as flag-service replica A
    participant S2B as flag-service replica B
    participant DB as PostgreSQL
    participant PORTAL as UDP Portal

    Note over APP,S2A: Bước 1 — Nạp lần đầu
    APP->>S2A: GET /sdk/config (Bearer sdk key)
    S2A-->>APP: payload + ETag: cfgVersion=41
    Note over APP: Lưu vào cache in-memory<br/>Ghi nhớ cfgVersion = 41

    Note over APP,S2A: Bước 2 — Đăng ký nhận cập nhật
    APP->>S2A: GET /sdk/stream?since=41<br/>Last-Event-ID: 41 (SSE)
    Note over S2A: Nếu since < cfgVersion hiện tại<br/>→ đẩy ngay full snapshot, đóng khoảng trống
    S2A-->>APP: : heartbeat mỗi 20 giây

    Note over PORTAL,DB: Bước 3 — Người dùng bật flag ở môi trường prod
    PORTAL->>S2B: PATCH /internal/flag-envs/:id { isEnabled: true }
    S2B->>DB: Transaction: (1) UPDATE environments config_version+1 RETURNING v<br/>(2) UPDATE flag_env_configs (3) INSERT config_change_log(v)<br/>(4) NOTIFY flag_changed {environmentId, configVersion} — TRONG transaction, chỉ giao khi commit

    Note over DB,S2A: Bước 4 — Fan-out giữa các replica
    DB-->>S2A: LISTEN nhận được notification
    DB-->>S2B: LISTEN nhận được notification
    S2A-->>APP: event: flag_changed<br/>id: 42<br/>data: { delta }
    Note over APP: Cập nhật cache<br/>cfgVersion = 42

    Note over APP: Bước 5 — Đánh giá flag (không có network)
    Note over APP: getBooleanDetails() → đọc cache → < 1ms
```

**Kiến trúc lan truyền — polling là nền, `NOTIFY` là bộ tăng tốc [ADR-05]:**

```
Tầng 1 — SỰ THẬT   poll Environment.config_version mỗi 500ms
                    lệch ⇒ lấy snapshot đầy đủ (có cache + ETag)
                    → luôn đúng, không phụ thuộc gì khác

Tầng 2 — NHANH     delta từ ConfigChangeLog, con trỏ theo config_version
                    yêu cầu LIÊN TỤC (n+1); hổng hoặc config_hash lệch
                    → tự rơi về tầng 1

Tầng 3 — ĐÁNH THỨC NOTIFY gọi vòng poll dậy sớm  → độ trễ ~150ms (đo trên Supabase)
                    không có ⇒ chờ hết chu kỳ    → độ trễ ≤ 500ms

→ Mất tầng 3 (pooler transaction mode, serverless autosuspend): CHẬM HƠN.
→ Tầng 2 có bug bất kỳ:                                          TỰ SỬA.
→ Không nhánh nào dẫn tới trạng thái SAI.
```

> **[v4.2] Nạp snapshot là MỘT câu lệnh SQL.** Bộ ba `(config_version, config_hash, snapshot)` được đọc trong một `SELECT` duy nhất (`json_agg` lồng ba tầng), nên cùng nói về một ảnh chụp bằng cấu trúc — không cần transaction hay mức cô lập riêng: PostgreSQL cho một câu lệnh không `FOR UPDATE` chỉ thấy dữ liệu đã commit trước khi câu lệnh bắt đầu (tài liệu PostgreSQL 17, mục 13.2.1 Read Committed Isolation Level). Đo 12/09/2026 trên env seed: đường cũ 9 truy vấn Prisma trong transaction `RepeatableRead` mất 957ms, đường mới 1 truy vấn mất 77ms. Cùng câu lệnh ấy chạy dưới row-lock của đường ghi (bước 3 ở §8.4), nên phần đọc dưới khoá `environments` là một round trip. Ngân sách chờ pool không mất theo transaction: nó chuyển xuống tầng adapter cho mọi truy vấn của mọi service (`DB_POOL.acquireTimeoutMs`), và hết hạn được dịch thành 503 `PROVIDER_UNAVAILABLE` như `P2028`.

**Ba biện pháp bắt buộc** (thiếu là hỏng ở tải thật, không hỏng ở test):

| Biện pháp | Vì sao |
| --------- | ------ |
| Cache snapshot theo `(environmentId, keyType)`, xóa khi version tăng | 500 SDK cùng phát hiện thay đổi ⇒ **một** truy vấn DB thay vì 500 |
| Jitter 0–200ms vào chu kỳ poll | Các instance không đồng pha |
| `UPDATE environments ... RETURNING config_version` là thao tác **đầu tiên** của mọi transaction đổi flag; outbox ghi **cuối cùng** | Hàng này là điểm tuần tự hóa duy nhất ⇒ không deadlock, và thứ tự version = thứ tự commit (ADR-05) |

**Năm cơ chế tin cậy — thiếu bất kỳ cái nào thì SSE không dùng được ở production:**

| Vấn đề | Cơ chế | Chi tiết |
| ------ | ------ | -------- |
| **Nhiều replica** — Portal PATCH trúng replica B, app đang cắm SSE ở replica A ⇒ không nhận được event | Outbox `ConfigChangeLog` + poll; `NOTIFY` để tăng tốc | Mọi replica poll `WHERE config_version > $last ORDER BY config_version` mỗi 500ms — **hoạt động kể cả sau connection pooler**. Nếu `LISTEN/NOTIFY` khả dụng thì replica được đánh thức ngay thay vì chờ hết chu kỳ. Payload delta nằm trong bảng nên không vướng giới hạn 8000 byte của `NOTIFY` |
| **Mất event** — mạng chập chờn, proxy cắt kết nối, replica restart | `config_version` đơn điệu tăng + `Last-Event-ID` = version | Mỗi thay đổi tăng version của environment. SDK gửi `since`; nếu server thấy `since` cách xa version hiện tại, nó đẩy **full snapshot** thay vì delta. Replica restart thì đọc tiếp từ con trỏ đã lưu — **replay được**, điều mà Redis Pub/Sub không có |
| **Race lúc khởi động** — event xảy ra giữa lúc GET config và lúc SSE kết nối xong | `ETag` của lần GET đầu chính là `since` của SSE | Khoảng trống được server phát hiện và bù bằng snapshot ở ngay lần kết nối đầu tiên |
| **Proxy đóng kết nối idle** (nginx, ALB thường 60s) | Heartbeat `:\n\n` mỗi 20 giây | Đồng thời cho SDK biết kết nối còn sống để không reconnect thừa |
| **Proxy đệm SSE** (nginx ingress, một số CDN) | Response header `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, `Content-Type: text/event-stream` [v4] | Không có `X-Accel-Buffering: no`, nginx gom event lại tới khi đầy buffer — SDK nhận muộn hàng chục giây mà không có lỗi nào |
| **Môi trường chặn SSE** (một số corporate proxy, serverless runtime) | Polling fallback | SDK tự chuyển sang `GET /sdk/config` kèm `If-None-Match` mỗi 30s sau 3 lần SSE thất bại liên tiếp. `304 Not Modified` khi không đổi ⇒ chi phí gần bằng 0 |

**Hợp đồng của `GET /sdk/stream` [v4.1]** — thứ provider §6.8 dựa vào, nên chốt từng câu:

| Câu hỏi | Luật |
| ------- | ---- |
| Con trỏ lấy ở đâu | `Last-Event-ID` THẮNG `?since=`: `EventSource` tự gửi `Last-Event-ID` khi nối lại, còn URL vẫn giữ `since` của lần đầu. Nhận ba dạng `41`, `"41"`, `W/"41"` — `since` chép nguyên từ ETag vẫn dùng được. Sai dạng ⇒ 400 |
| Không có con trỏ | Đẩy `snapshot` ngay |
| Con trỏ < version của replica | Đẩy `snapshot` |
| Con trỏ = version | Chỉ gửi header, ngay lập tức — SDK biết đã nối mà không phải chờ nhịp tim |
| Con trỏ > version của replica | Replica này đang tụt (SDK lấy cấu hình ở replica khác). Đối chiếu version THẬT trong database: ≥ con trỏ ⇒ đánh thức watcher, KHÔNG gửi gì cho tới khi cache đuổi kịp; < con trỏ ⇒ environment bị restore ⇒ `snapshot`. Không bao giờ kéo SDK lùi về cấu hình cũ chỉ vì nối nhầm replica |
| `event: snapshot` | `id` = `configVersion`; `data` đúng bằng body của `GET /sdk/config` |
| `event: flag_changed` | `id` = `toVersion`; `data: { fromVersion, toVersion, configHash, changes: [{ configVersion, kind: "flag", flag }] }`. Chỉ gửi khi stream đang ở đúng `(version, hash)` của `fromVersion`, ngược lại gửi `snapshot`. `configHash` là hash TẠI `toVersion` — áp xong phải khớp (I15c). `kind` là `flag`, hoặc **[v4.3]** `trackedFlags` (`{ kind: "trackedFlags", trackedFlags }` — thay CẢ tập, đã sắp `COLLATE "C"`, từ outbox `rollout.tracked`/`rollout.untracked`); **[v4.6]** `flagAbsent` (`{ kind: "flagAbsent", key }` — ghi lên flag DRAFT, áp = xoá entry cùng key nếu có; KHÔNG phải kind lạ, không RESYNC); **[v4.9]** `segment` (`{ kind: "segment", segment }` — thay segment cùng `id`) và `segmentAbsent` (`{ kind: "segmentAbsent", id }`), cả hai sinh từ outbox `segment.updated`; `sdkkey.revoked` KHÔNG sinh phần tử nào. `changes` được phép rỗng. Không mang trường kiểm toán nào (như `rolloutSessionId`) |
| `CHANGEFEED_MODE=snapshot` | **[v4.9]** Mọi thay đổi NỘI DUNG xuống dạng `snapshot` — đúng thứ E4 muốn đo băng thông. Một ngoại lệ: version tiến mà `configHash` KHÔNG đổi (thu hồi khoá) vẫn xuống `flag_changed` RỖNG, vì không có nội dung nào để gửi |
| `retry:` | Gửi ở đầu stream và trước khi đóng lúc tắt máy, giá trị ngẫu nhiên 1–10 giây — N tiến trình mất kết nối cùng lúc không nối lại cùng một mili-giây |
| Thu hồi khoá | Khoá được kiểm trước MỖI lần đẩy — không dữ liệu mới nào tới khoá đã thu hồi. **[v4.9]** Mỗi lượt giao hỏi database MỘT lần cho tập khoá đang mở: khoá CÓ trong lần hỏi đó mà không còn active ⇒ đóng stream NGAY, trước khi xét vị trí con trỏ. Stream mở SAU lần hỏi (khoá của nó chưa được hỏi) chờ vòng kiểm 5 giây. Khi database không đọc được, vòng kiểm GIỮ stream (fail-open) tới khi database về — một sự cố database không được biến thành một lần ngắt hàng loạt SDK đang chạy đúng |
| Hạn mức | Limiter riêng cho việc mở stream (1 000 lần/phút/khoá) và tối đa 1 000 stream đồng thời/khoá/replica; vượt ⇒ 429 kèm `Retry-After`. Replica đang tắt ⇒ 503 kèm `Retry-After` |
| Client chậm | Backlog của một stream vượt 1 MiB ⇒ huỷ stream; client nối lại bằng `Last-Event-ID` và nhận `snapshot` mới. Tổng backlog mọi stream có trần 64 MiB mỗi tiến trình. **[v4.9]** Mức backlog được xét theo mức nó có LÚC LƯỢT GIAO BẮT ĐẦU — phần chính lượt đó vừa ghi vào không tính là chậm, nếu không thì một snapshot lớn tự biến mọi stream thành chậm |
| **[v4.9]** Lô delta quá lớn | Tổng `payload` của các dòng đọc sau con trỏ vượt `CHANGE_FEED.maxDeltaBytes` (8 MiB) ⇒ gửi `snapshot` với lý do `too-large`. KHÔNG đếm vào circuit breaker: đây là quyết định về KÍCH THƯỚC, không phải một lần tầng 2 hỏng — một lần sửa segment ở trần fan-out sang mọi environment là chuyện bình thường, và ngắt mạch vì nó sẽ tắt tầng 2 suốt 5 phút cho một hệ đang chạy đúng |

**Phía provider [v4.7]** (hiện thực ở §6.8): bootstrap = `GET /sdk/config` rồi mở stream với `since` = version ĐÃ ÁP. Bootstrap hỏng (429, 503, mạng, hoặc quá hạn `PROVIDER.configRequestTimeoutMs` = 5 giây — mỗi lần `GET /sdk/config` có hạn riêng, server nhận kết nối rồi im không treo được vòng đồng bộ) ⇒ mở ngay stream KHÔNG con trỏ — event `snapshot` đầu tiên là bootstrap; limiter mở stream (1 000/phút/khoá) rộng hơn `/sdk/config` (100/phút/khoá), nên N tiến trình khởi động cùng lúc không bị 429 dây chuyền. RESYNC = stream mới không con trỏ. Polling của DEGRADED là REVALIDATE (`If-None-Match`, 304 khi không đổi) — khác RESYNC: khi cache đang cần RESYNC thì poll KHÔNG gửi `If-None-Match`, và một lần poll không bao giờ kéo lùi version mà stream đã áp (trừ khi cache đang cần RESYNC — lúc đó body của server là sự thật). Stream rỗi quá 2,5 × nhịp tim (không một byte nào) ⇒ coi là kết nối nửa mở: huỷ và đếm một lần hỏng. Bộ đếm hỏng chỉ về 0 khi stream đã GỬI một byte — proxy trả header rồi giữ mọi byte vẫn dẫn tới polling. Stream kết thúc sạch (server tắt êm) ⇒ nối lại SAU `retry:` mà server vừa gửi, không tính hỏng (không thế thì rolling restart của Service 2 thành bão nối lại cùng một mili-giây — đo trên bản đầu: 14 733 lần mở trong 300 ms); kết thúc mà chưa gửi byte nào ⇒ tính là hỏng. Jitter của backoff không bao giờ kéo lần thử sớm hơn `Retry-After` hay `retry:`. `Retry-After` đọc được cả số giây lẫn HTTP-date.

**Vì sao SSE chứ không phải WebSocket:** chỉ cần đẩy một chiều server → SDK; SSE có sẵn cơ chế reconnect và `Last-Event-ID` trong chuẩn HTML, đi qua được HTTP/2 và mọi proxy hiểu HTTP thường.

**SSE ở trình duyệt [v4]:** `EventSource` **không gửi được header `Authorization`** và trình duyệt giới hạn 6 kết nối/domain trên HTTP/1.1. Với CLIENT key (vốn public), `GET /sdk/stream?mode=notify&key=…` chấp nhận key trong query string (chỉ báo "đã đổi", không mang cấu hình), Service 2 phục vụ qua HTTP/2, và OFREP provider gọi lại `POST /ofrep/v1/evaluate/flags` khi nhận thông báo.

**Vì sao Local Evaluation:** remote evaluation ~50–200ms/lần gọi và tạo phụ thuộc runtime cứng — flag service chết thì app của developer chết theo. Local evaluation cho latency < 1ms và **fail-static**: mất kết nối thì SDK tiếp tục dùng cache cuối cùng, ứng dụng vẫn chạy đúng.

### 6.4 Consistent Hashing và phân phối theo trọng số [vá B8; v4: distribution]

```typescript
import murmur from "murmurhash3js";

const TOTAL_BUCKETS = 100_000; // đơn vị 0,001% — hỗ trợ ngưỡng 0.5%

interface BucketInput {
  /** Giá trị của thuộc tính stickiness — mặc định targetingKey */
  stickyValue: string | undefined;
  flagKey: string;
  /** Salt cố định sinh khi tạo rule — hai rule phân phối khác nhau chọn hai nhóm khác nhau */
  bucketSalt: string;
}

/**
 * [v4.1] Bam tren BYTE UTF-8, khong bam tren chuoi JS.
 *
 * `murmurhash3js` doc khoa bang `charCodeAt(i) & 0xff`, tuc cat moi ky tu con
 * byte thap cua UTF-16. Da do: `hash("Nguyen" co dau) === hash("NguyAn")`, va
 * 95/95 cap ky tu `C` vs `C+0x100` deu va cham. Ba hau qua, ca ba deu im lang:
 *
 *   1. Hai tenant ten khac nhau roi dung cung bucket — canary 10% boc trung
 *      hoac truot ca cum thay vi lay mau ngau nhien.
 *   2. Cung mot nguoi dung tren iOS (NFD) va Android (NFC) nhan HAI variant
 *      khac nhau. Bat bien I2 (sticky theo user) vo ma khong ai thay.
 *   3. SDK ngon ngu khac dung murmur3 chuan tren byte UTF-8 se ra bucket khac
 *      cho MOI chuoi co dau. Bat bien I26 (local == OFREP) vo.
 *
 * Khong test tieng Anh nao lo ra duoc ba dieu tren.
 *
 * Cach vá: chuan hoa NFC roi ma hoa UTF-8, doc lai bang `latin1` de moi code
 * unit dung bang mot byte. Da do: voi ASCII ket qua KHONG DOI (2000/2000), nen
 * tuong thich nguoc va khop murmur3 chuan; voi tieng Viet het va cham; NFD va
 * NFC cho cung hash; phan bo van deu (9.91% roi vao 10% dau tren 20 000 user).
 */
const utf8Bytes = (value: string): string =>
  Buffer.from(value.normalize("NFC"), "utf8").toString("latin1");

function bucketOf({ stickyValue, flagKey, bucketSalt }: BucketInput): number {
  return murmur.x86.hash32(utf8Bytes(`${bucketSalt}:${flagKey}:${stickyValue}`)) % TOTAL_BUCKETS;
}

type Pick =
  | { kind: "variant"; variantId: string }
  | { kind: "distribution"; variantId: string }
  | { kind: "no-sticky" };

/** Chọn variant từ rule.serve. Với distribution, bucket rơi vào khoảng tích lũy nào thì lấy variant đó. */
function pickVariant(rule: FlagTargetingRule, input: BucketInput): Pick {
  if (rule.serve.kind === "variant") return { kind: "variant", variantId: rule.serve.variantId };

  // [FIX] v2 hash thẳng context.userId. Nếu undefined (người dùng ẩn danh) thì mọi người dùng
  // ẩn danh hash ra CÙNG MỘT chuỗi → tất cả rơi vào cùng một bucket → hoặc tất cả thấy, hoặc không ai thấy.
  if (input.stickyValue == null || input.stickyValue === "") return { kind: "no-sticky" };

  const b = bucketOf(input);
  let acc = 0;
  for (const w of rule.serve.weights) {        // thứ tự weights cố định theo variantId — không sort lúc chạy
    acc += w.weight;
    if (b < acc) return { kind: "distribution", variantId: w.variantId };
  }
  return { kind: "distribution", variantId: rule.serve.weights.at(-1)!.variantId }; // tổng = 100 000 nên không tới đây
}
```

| Sửa so với v2/v3 | Vấn đề | Cách sửa |
| ---------------- | ------ | -------- |
| **Người dùng ẩn danh** | `undefined` userId ⇒ toàn bộ traffic ẩn danh vào cùng một bucket ⇒ canary 10% có thể thành 0% hoặc 100% thực tế | Trả `no-sticky`, rule bị bỏ qua, evaluator đi tiếp (reason `DEFAULT` nếu không rule nào khớp); **[v4.7]** Không có tuỳ chọn `anonymousFallback`: "sticky-session" cần một nguồn session mà provider phía server không có (§16) — ứng dụng muốn sticky cho khách vô danh tự đặt `targetingKey` = id phiên của nó. **Khác Unleash** (Unleash chọn ngẫu nhiên khi thiếu định danh) — UDP không giả vờ đã phân nhóm |
| **Thuộc tính stickiness cứng** | Chỉ hash `userId`; không rollout theo `accountId` (B2B: cả công ty cùng thấy hoặc cùng không) được | `FeatureFlag.stickiness_attribute` cấu hình được, mặc định `targetingKey` theo chuẩn OpenFeature |
| **Thiếu salt theo rule** | Hai rule 10% trên cùng flag chọn **đúng cùng nhóm người** — sai lệch thống kê nghiêm trọng khi so sánh hai nhánh | `bucket_salt` sinh 1 lần khi tạo rule, không đổi về sau (đổi = xáo lại nhóm người dùng) |
| **Chỉ hỗ trợ số nguyên** | `% 100` không biểu diễn được 0.5% — nhu cầu thật khi canary trên traffic lớn | 100 000 bucket — **độ phân giải như LaunchDarkly** (Unleash chỉ chuẩn hóa về 1..100 và đã từ chối hỗ trợ dưới 1%; v3 ghi "cùng lựa chọn với Unleash" là sai) |
| **Percentage rồi fall-through (v3)** | Chia 3 variant bằng chuỗi rule 33% → 33% → default cho ra 33/22/45; không làm được "10% người dùng ở VN" | Rule = điều kiện (ai) + `serve` (phục vụ gì: một variant hoặc phân phối tổng 100 000). Cùng mô hình với LaunchDarkly, Unleash variants, flagd `fractional` |
| **MD5** | Chậm hơn và mang hàm ý mật mã không cần thiết | MurmurHash3 — cùng hàm hash với Unleash và flagd; đây không phải bài toán bảo mật mà là bài toán phân phối đều |

> **Bất biến quan trọng, và phạm vi đúng của nó:** `bucket_salt` **không được đổi** khi người dùng chỉnh trọng số. Tăng `on` từ 10% → 20% phải là *mở rộng* nhóm cũ (ai đang thấy vẫn tiếp tục thấy), không phải bốc lại nhóm mới. Thứ tự `weights` cố định theo `variantId` nên khoảng tích lũy chỉ **dịch**, không đảo.
>
> **Nhưng "chỉ dịch" không có nghĩa là mọi variant đều sticky.** Với ba variant trở lên, tăng trọng số của variant **đứng trước** làm dịch khoảng của **mọi variant sau nó**: người dùng ở cuối khoảng của variant B có thể rơi sang C dù không ai đụng tới B hay C. Vì vậy I1 được phát biểu chính xác là: *tập người dùng của **variant đang được ramp** ở trọng số nhỏ là tập con của chính nó ở trọng số lớn hơn* — không phải "mọi variant đều giữ nguyên nhóm". Đây là hành vi chung của mô hình khoảng tích lũy (LaunchDarkly cũng vậy) và **chấp nhận được với canary**, vốn luôn là hai nhánh; nó chỉ thành vấn đề với thử nghiệm nhiều nhánh chạy dài. Ghi ở §16. Test I1 kiểm đúng phát biểu đã thu hẹp này, không kiểm một mệnh đề mạnh hơn thứ hệ thống bảo đảm.

### 6.5 Flag Evaluation Algorithm [v4: một evaluator cho local và OFREP]

```typescript
function evaluateFlag(
  flagKey: string,
  expectedType: FlagType,
  codeDefault: unknown,
  context: EvaluationContext,
  cache: FlagCache, // cache của ĐÚNG environment gắn với SDK key (local) hoặc snapshot in-memory của Service 2 (OFREP)
): ResolutionDetails {
  if (!cache.ready)
    return { value: codeDefault, reason: "ERROR", errorCode: "PROVIDER_NOT_READY" };

  const flag = cache.getFlag(flagKey);
  if (!flag)
    return { value: codeDefault, reason: "ERROR", errorCode: "FLAG_NOT_FOUND" };

  // [v4] Flag ARCHIVED vẫn có mặt trong snapshot dưới dạng tombstone { key, archived: true }.
  // v3 bỏ flag archived khỏi payload nên SDK trả FLAG_NOT_FOUND thay vì DISABLED như §6.7 hứa.
  if (flag.archived)
    return { value: codeDefault, reason: "DISABLED", flagMetadata: { archived: true } };

  if (flag.flagType !== expectedType)
    return { value: codeDefault, reason: "ERROR", errorCode: "TYPE_MISMATCH" };

  const envConfig = flag.envConfig; // đã là của đúng environment
  if (!envConfig.isEnabled)
    return { value: codeDefault, reason: "DISABLED" };

  const meta = { envId: envConfig.environmentId, stale: cache.stale };
  const stickyValue = context[flag.stickinessAttribute] ?? context.targetingKey;

  for (const rule of envConfig.rules) {
    // rules đã được sắp theo priority tăng dần lúc dựng cache — không sort mỗi lần gọi
    if (!matches(rule, context, cache)) continue;

    const pick = pickVariant(rule, { stickyValue, flagKey, bucketSalt: rule.bucketSalt });
    if (pick.kind === "no-sticky") continue;   // distribution nhưng không có định danh ổn định → bỏ qua rule này

    const variant = flag.variantsById[pick.variantId];
    if (!variant)   // [v4] không throw — v3 truy cập flag.variants[key].value và có thể crash app khách
      return { value: codeDefault, reason: "ERROR", errorCode: "GENERAL", errorMessage: "orphan variant" };

    return {
      value: variant.value,
      variant: variant.key,
      reason: pick.kind === "distribution" ? "SPLIT" : "TARGETING_MATCH",
      flagMetadata: { ...meta, ruleId: rule.id },
    };
  }

  const defId = envConfig.defaultVariantId ?? flag.defaultVariantId;
  const def = flag.variantsById[defId];
  if (!def)
    return { value: codeDefault, reason: "ERROR", errorCode: "GENERAL", errorMessage: "orphan default variant" };
  return { value: def.value, variant: def.key, reason: "DEFAULT", flagMetadata: meta };
}

/** "Ai khớp" — tách khỏi "phục vụ gì" (pickVariant ở §6.4) */
function matches(rule: FlagTargetingRule, ctx: EvaluationContext, cache: FlagCache): boolean {
  switch (rule.ruleType) {
    case "ALL":
      return true;
    case "USER_BASED":
      // Set thay vì Array.includes — O(1) thay vì O(n) với danh sách 10 000 user
      return rule.userIdSet.has(String(ctx.targetingKey));
    case "ATTRIBUTE_BASED":
      return rule.condition.all.every((c) => evaluateAttributeCondition(c, ctx));
    case "SEGMENT": {
      const seg = cache.getSegment(rule.condition.segmentId);
      if (!seg) return false;   // segment đã xóa → rule không khớp; validator chặn xóa segment còn tham chiếu
      return (seg.userIdSet?.has(String(ctx.targetingKey)) ?? false)
          || seg.conditions.all.every((c) => evaluateAttributeCondition(c, ctx));
    }
    default:
      return false;
  }
}
```

**Ba tối ưu ở tầng dựng cache** (chạy 1 lần khi nhận payload, không phải mỗi lần đánh giá):

| Tối ưu | Trước | Sau |
| ------ | ----- | --- |
| Sắp rule theo `priority` | `.sort()` mỗi lần gọi — O(n log n) trên đường nóng | Sắp sẵn khi dựng cache |
| `userIds` | `Array.includes()` — O(n) | `Set` — O(1) |
| Tra variant | Duyệt mảng | `Record<variantId, variant>` |

> **Cùng một hàm ở hai nơi:** package `@udp/flag-evaluator` được SDK server (local) và Service 2 (OFREP, `/internal/flags/:id/evaluate`, Flag Evaluation Tester trên Portal) dùng chung. Bất biến I26: property-based test sinh context ngẫu nhiên, khẳng định local và OFREP cho cùng `ResolutionDetails`.

**Đặc tả lõi [v4.6] — ghi đè đoạn mã trên ở những chỗ khác nhau:**

- **Hai lớp.** Lõi `evaluate(prepared, flagKey, context, { expectedType? })` thuần, không nhận `codeDefault`, trả `Evaluation` (`value`/`variant` chỉ có khi TARGETING_MATCH, SPLIT, DEFAULT). `PROVIDER_NOT_READY` và `stale` thuộc lớp provider (§6.8). Không bao giờ ném (I33): snapshot dựng một lần (`prepareSnapshot`), mọi phần sai hình được đánh dấu HỎNG.
- **Rule hỏng ⇒ ERROR `GENERAL` tại chỗ**, không bỏ qua: bỏ một rule đổi rule nào khớp tiếp theo (ADR-03 d). Rule kiểu lạ cũng vậy.
- **Sticky**: thuộc tính stickiness, VẮNG hoặc `null` thì lùi về `targetingKey`; chuỗi giữ nguyên; số hữu hạn và boolean qua `Number::toString` của ECMAScript (bản Python phải theo đúng luật đó); mọi thứ khác ⇒ không sticky, rule phân phối bị bỏ qua. Không tuỳ chọn nào đổi luật này.
- **`USER_BASED`**: `targetingKey` phải là chuỗi không rỗng.
- **Segment**: khớp ⇔ `userIds` chứa `targetingKey` HOẶC (`all` KHÔNG rỗng VÀ mọi điều kiện đúng) — sửa lỗi `[].every(...) === true` của đoạn mã trên. Kết quả segment nhớ trong một lượt đánh giá.
- **Chuỗi so sau NFC ở cả hai phía** (context và rule) — cùng luật `bucketOf` (I2).

**`evaluateAttributeCondition` [v4.6]** — tra KHOÁ PHẲNG, chỉ thuộc tính riêng; thuộc tính vắng/`null` ⇒ **false với MỌI toán tử, kể cả `neq`/`nin`**; so CHẶT, không ép kiểu (`neq` không phải phủ định của `eq`: khác kiểu thì cả hai false). Mỗi toán tử đúng MỘT kiểu `value`, cưỡng chế lúc ghi (union theo `operator`):

| Toán tử | `value` | Ngữ cảnh phải là | Ghi chú |
| ------- | ------- | ---------------- | ------- |
| `eq`, `neq` | chuỗi \| số \| boolean | cùng kiểu | `===` / `!==` |
| `in`, `nin` | mảng chuỗi (1–1 000) | chuỗi | Set dựng sẵn |
| `gt`, `gte`, `lt`, `lte` | số hữu hạn | số hữu hạn | NaN/±∞ ⇒ false |
| `contains`, `startsWith`, `endsWith` | chuỗi (1–256) | chuỗi | phân biệt hoa thường |
| `semverGt`, `semverLt` | SemVer 2.0 | chuỗi SemVer 2.0 (không tiền tố `v`) | thứ tự §11 của semver.org; build metadata không tham gia; số giữ dạng chuỗi (không làm tròn) |
| `regex` | pattern ≤ 200 ký tự, **đã ở dạng NFC**, cờ `u`, không backreference/lookaround, qua phân tích ReDoS ở S2. **[v4.11, Plan #47, D-P35]** Ngữ pháp KHẢ CHUYỂN giữa các SDK: không `\p{…}`, không cờ nội tuyến `(?i:…)`, tên nhóm là định danh ASCII không trùng | chuỗi ≤ 256 ký tự (dài hơn ⇒ false) | Biên dịch NGUYÊN VĂN — chuẩn hoá hộ đổi ngữ nghĩa (`(e\u0301|é)*` an toàn thành `(é|é)*` hàm mũ). JS không có timeout cho regex — trần độ dài là lớp chặn cuối |

Giới hạn (`CONDITION_LIMITS`, một bộ số cho GHI và ĐÁNH GIÁ): tên thuộc tính ≤ 100 ký tự (không `__proto__`), ≤ 20 điều kiện mỗi rule/segment, `in`/`nin` ≤ 1 000 giá trị, chuỗi ≤ 256, pattern ≤ 200, chuỗi đem so regex ≤ 256, `userIds` ≤ 10 000 (mỗi id ≤ 256). Phân tích ReDoS (`recheck`, trong worker — không chặn event loop của S2) tối đa **20 pattern khác nhau mỗi lần ghi**, 1 giây mỗi pattern; `unknown` bị từ chối như `vulnerable`. **[v4.9] Đường ghi rule VÀ CRUD segment cùng gọi phép phân tích này**, và gọi TRƯỚC khi mở transaction — tới 20 giây phân tích không được giữ khoá environment. Hình `Segment.conditions` giữ bằng CHECK `segments_conditions_shape`: đúng hai khoá `all`/`userIds`, `userIds` toàn chuỗi, `all` toàn object.

### 6.6 Telemetry — gắn nhãn variant vào metric HTTP, nền tảng của đóng góp C1 [vá B6; v4 viết lại]

Đây là mảnh ghép làm cho auto-rollback ở tầng feature flag khả thi. Không có nó, không có cách nào biết một request đã chạy nhánh nào của flag. v3 mô tả sai ở ba chỗ, v4 sửa cả ba:

| Vấn đề của v3 | Vì sao sai | v4 |
| ------------- | ---------- | -- |
| `FlagBaggage.set(otelContext.active(), …)` trong hook | OpenTelemetry context và baggage **bất biến**: `propagation.setBaggage()` trả về context *mới*, middleware HTTP đang chạy không nhìn thấy. Code như viết không hoạt động | Request-scoped store bằng **`AsyncLocalStorage`** do middleware tạo *trước* handler; hook ghi vào store đó |
| Tự viết span attribute `feature_flag.variant` và counter `udp_flag_evaluation_total` | `feature_flag.variant` đã **deprecated** trong OTel semconv (nay là `feature_flag.result.variant`, `feature_flag.provider.name`, `feature_flag.result.reason`); OpenFeature đã có `@openfeature/open-telemetry-hooks` (**[v4.7]** bản 1.0: `SpanHook`, `MetricsHook` — không còn `TracingHook`) làm đúng việc này | Dùng hook chính thức cho span và counter; phần **riêng của UDP** chỉ là gắn nhãn variant vào metric HTTP |
| Hai lược đồ nhãn mâu thuẫn: `feature_flag_dark_mode="on"` (§6.6) và `feature_flag_key`/`feature_flag_variant` (§7.4); không nói gì về request đánh giá **nhiều** flag | Với cặp key/variant, một request đánh giá 20 flag không biểu diễn được bằng một series; với **tên nhãn** theo flag (`ff_<key>`), series nhân theo tích số variant ⇒ nổ cardinality, và prom-client không cho thêm tên nhãn sau khi histogram đã tạo | **Chỉ gắn nhãn cho flag đang có rollout** (`trackedFlags`, ≤ 3 mỗi environment), dùng **một tên nhãn cố định `ff`** mang giá trị ghép `"<flagKey>=<variant>"`, cộng thêm chứ không nhân chéo; chi phí đo ở E14 |

```typescript
// [v4.7] Mã thật: packages/openfeature-provider/src/{labels,metrics}.ts — rút gọn ở đây
import { OpenFeature } from "@openfeature/server-sdk";
import { SpanHook, MetricsHook } from "@openfeature/open-telemetry-hooks";   // chính thức (1.0)
import { AsyncLocalStorage } from "node:async_hooks";

// ---- 1. Hook chính thức: span attributes + counter theo semconv, không viết lại ----
OpenFeature.addHooks(new SpanHook(), new MetricsHook());
//   feature_flag.key, feature_flag.provider.name, feature_flag.result.variant, feature_flag.result.reason

// ---- 2. Phần riêng của UDP: request-scoped store (entry chính — KHÔNG kéo prom-client) ----
interface RequestLabels { flags: Map<string, string> }        // flagKey → variantKey, chỉ tracked flags
export const requestStore = new AsyncLocalStorage<RequestLabels>();

/**
 * [v4.7] Provider TỰ gắn hook này (`provider.hooks`) — developer không cài, không cấu hình.
 * trackedFlags: `Set` do provider giữ và sửa TẠI CHỖ khi snapshot/delta đổi tập (§6.3).
 * Giới hạn mặc định 3 flag/environment (RolloutSession bị từ chối nếu vượt) — cardinality có trần.
 */
export class UDPRequestLabelHook implements Hook {
  constructor(private readonly tracked: () => ReadonlySet<string>) {}
  after(hookCtx: HookContext, details: EvaluationDetails<FlagValue>): void {
    try {
      const store = requestStore.getStore();
      if (store === undefined || details.variant === undefined) return;  // ngoài request / DISABLED / ERROR
      if (!this.tracked().has(hookCtx.flagKey)) return;
      store.flags.set(hookCtx.flagKey, details.variant);                  // lần đánh giá cuối trong request thắng
    } catch {
      // hook `after` ném ⇒ SDK trả default thay giá trị thật: đo lường không được đổi hành vi app (I33)
    }
  }
}

// ---- 3. Middleware — subpath "udp-openfeature/metrics", prom-client là PEER ----
export function udpMetricsMiddleware(options: UdpMetricsOptions = {}) {
  // lấy lại histogram nếu đã đăng ký (tạo middleware hai lần không ném); cùng tên mà THIẾU
  // nhãn (app tự đăng ký tên chuẩn OTel này) ⇒ NÉM rõ lúc dựng — không thì mọi lần ghi ném
  // rồi bị nuốt, không series nào, mọi rollout FLAG_LEVEL hết hạn im lặng
  const histogram = histogramOf(options.registry ?? register);
  return (req, res, next) => {
    // Store giữ trong CLOSURE: listener `finish`/`close` chạy trong async context của nơi
    // phát sự kiện — `getStore()!` ở đó (bản v4 cũ) có thể là undefined và làm sập app khách
    const labels: RequestLabels = { flags: new Map() };
    const started = process.hrtime.bigint();
    let recorded = false;
    const record = (status: string) => {
      if (recorded) return;                         // `finish` luôn kéo theo `close`: ghi ĐÚNG MỘT lần
      recorded = true;
      try {
        const seconds = Number(process.hrtime.bigint() - started) / 1e9;
        const base = { service_name, service_version,               // OTEL_SERVICE_NAME, OTEL_RESOURCE_ATTRIBUTES
                       http_route: routeOf(req) ?? "UNMATCHED",     // mẫu route, KHÔNG BAO GIỜ URL thô
                       http_request_method: req.method, http_response_status_code: status };
        // Một series tổng ff="", cộng một series cho MỖI tracked flag đã đánh giá — không nhân chéo
        histogram.observe({ ...base, ff: "" }, seconds);
        for (const [flagKey, variant] of labels.flags)
          histogram.observe({ ...base, ff: `${flagKey}=${variant}` }, seconds);  // [v4.4] key THÔ
      } catch { /* không bao giờ ném vào app khách */ }
    };
    res.on("finish", () => record(String(res.statusCode)));
    res.on("close", () => record(res.headersSent ? String(res.statusCode) : "499"));  // huỷ TRƯỚC header
    requestStore.run(labels, next);
  };
}
// Nhãn: service_name, service_version, http_route, http_request_method, http_response_status_code, ff
// Buckets: 0.005 … 5 giây. KHÔNG phát `namespace` — Prometheus gắn khi scrape (§7.4)
```

**Lược đồ nhãn (thống nhất cho §6.6, §7.4, §11):** một nhãn `ff` có giá trị `"<flagKey>=<variant>"` (ví dụ `ff="checkout-v2=on"`; **[v4.4]** key THÔ, không `sanitize`: giá trị nhãn Prometheus nhận mọi chuỗi, key đã giới hạn `[a-z0-9-]` ở Service 2, và một phép biến đổi ở hook mà bên truy vấn không biết làm cổng probe pha 2 không bao giờ mở), hoặc rỗng cho series tổng. Lý do dùng một nhãn giá trị ghép thay vì nhãn theo tên flag: tên nhãn Prometheus phải cố định khi tạo histogram (prom-client), còn flag được tạo động; giá trị nhãn thì tự do. Truy vấn của Service 3 lọc `ff="checkout-v2=on"` và so với `ff="checkout-v2=off"`. **[v4.7]** Mỗi request nằm trong series tổng `ff=""` VÀ trong series của mỗi tracked flag nó đánh giá, nên truy vấn không nhắm nhánh nào PHẢI lọc `ff=""` — không lọc là đếm 1 + T lần, tỉ lệ lỗi và p99 lệch (§7.4). `ff=""` cũng khớp series không có nhãn `ff` (app chưa cài middleware), nên tương thích ngược. Test hợp đồng đối chiếu tên metric và nhãn middleware phát với truy vấn của `@udp/metrics-provider`.

**Chi phí cardinality (E14):** với `T` tracked flags có `V` variant mỗi flag, `R` route, `S` status, `B` bucket: số series histogram = `R × S × M × (B + 3) × (1 + T × V)` **[v4.8: công thức chính xác — M method, mỗi bộ nhãn có B bucket hữu hạn + `+Inf` + `_sum` + `_count`; bản cũ `(B + 2)` không nói rõ]**. Với T = 3, V = 2 thì hệ số là 7 — cộng thêm, không nhân chéo. Đây là lý do `trackedFlags` bắt buộc: gắn nhãn cho *mọi* flag (v3) với 50 flag là hệ số 101, và nếu nhân chéo là 2^50. **[v4.8] Đo phía ứng dụng** (`pnpm --filter @udp/experiments e14`, `raw/E14-20260922-1542.json`): công thức `R·S·M·(B+3)·(1+T·V)` khớp TUYỆT ĐỐI ở 10/10 ô khi mọi tổ hợp xuất hiện; với provider + hook thật và phân phối hash thật, số series quan sát đạt 0,972–1 trần. T = 3, V = 2: 1 820 series, exposition 325,4 KiB, dựng `/metrics` 1,97 ms; đối chứng T = 50: 26 260 series (V = 2) và 52 260 series, 9,2 MiB, 93,8 ms (V = 4). Dung lượng TSDB sau 1 giờ và scrape duration phía Prometheus: sổ nợ (E14-prometheus).

**Ngữ nghĩa attribution — phải nói rõ khi bảo vệ:**

| Tình huống | Ý nghĩa của error rate theo variant |
| ---------- | ------------------------------------ |
| Chiến lược **Canary theo hash** (distribution ngẫu nhiên) | Hai nhóm `on`/`off` là hai mẫu ngẫu nhiên của cùng quần thể ⇒ chênh lệch error rate quy được cho nhánh flag. Đây là trường hợp duy nhất auto-rollback được phép chạy |
| **Attribute Split** (theo quốc gia, gói…) | Hai nhóm khác nhau về bản chất ⇒ confounded hoàn toàn. Chỉ hiển thị, **không** auto-rollback (§7.2) |
| Nhiều flag cùng rollout trong một service | Giả định các flag độc lập; tương tác giữa flag không tách được bằng nhãn cộng. Ghi ở §16, giới hạn 3 flag đồng thời |
| Request có lỗi do code không liên quan tới flag | Lỗi rơi đều vào cả hai nhóm (ngẫu nhiên) ⇒ không tạo chênh lệch; ngưỡng tương đối so với baseline (§7.4) lọc được nền lỗi sẵn có |
| Flag được đánh giá **sau** khi response đã gửi, hoặc trong job nền | Không có store ⇒ không gắn nhãn; chỉ có counter của MetricsHook. Ghi ở §16 |

```promql
# Error rate của nhánh "on" so với nhánh "off" của CÙNG MỘT deployment, cùng service_version
sum(rate(http_server_request_duration_seconds_count{
  service_name="checkout", ff="checkout-v2=on", http_response_status_code=~"5.."
}[1m]))
/
sum(rate(http_server_request_duration_seconds_count{
  service_name="checkout", ff="checkout-v2=on"
}[1m]))
```

| So sánh | Flagger / Argo Rollouts | LaunchDarkly Guarded Rollouts, GrowthBook, Statsig | UDP flag-level (C1) |
| ------- | ----------------------- | --------------------------------------------------- | ------------------- |
| Đơn vị so sánh | Pod version cũ vs mới | Variation của flag | Nhánh flag `on` vs `off`, **cùng một pod, cùng một binary** |
| Nguồn tín hiệu | Prometheus/Datadog của hạ tầng | Event do SDK gửi về nền tảng của vendor, hoặc metric import | **Prometheus/Datadog của hạ tầng** qua nhãn `ff` — app không gửi event đi đâu |
| Rollback | Đổi trọng số traffic, chờ pod ổn định | Đổi targeting của flag | Đổi `serve.weights` → SSE đẩy xuống SDK, **có hiệu lực trong vài trăm ms** |
| Cùng control loop với canary mức service | Chỉ mức service | Chỉ mức flag | **Cả hai**, cùng `RolloutSession`, cùng intent/audit |
| Mã nguồn mở, self-hosted | Có | Không (trừ Bucketeer, dùng goal event) | Có |

> **Giới hạn trung thực:** cách này yêu cầu app dùng `udpMetricsMiddleware()` (hoặc tự gắn nhãn `ff` từ store) và dùng `UDPFeatureFlagProvider` (**[v4.7]** hook do provider tự gắn) — Golden Path template đã tích hợp sẵn; với `Import Existing Repo`, Portal phát hiện thiếu và hướng dẫn thêm. **[v4.4]** Hai trường hợp, hai chỗ bắt: thiếu MIDDLEWARE thì `MetricsProvider.probe()` pha 1 báo `hasSeries = false` ngay ở màn hình tạo rollout và flag-level rollout bị chặn với thông báo rõ lý do; có middleware mà thiếu HOOK (hoặc SDK chưa nhận `trackedFlags`) thì probe pha 2 ở Service 3 không thấy nhãn `ff` — rollout HOLD không áp bậc nào, lý do hiện trên trang chi tiết, quá `labelWaitSeconds` thì FAILED/EXPIRED. Không bao giờ chạy mù. (Pha 2 không đặt ở màn tạo được: hook chỉ gắn nhãn cho flag đã track, và flag chỉ được track sau khi rollout tồn tại.) Ngôn ngữ khác Node.js cần port middleware + store (Python: `contextvars`); §11 và §17.

### 6.7 Flag Lifecycle

```mermaid
stateDiagram-v2
    [*] --> DRAFT : Tạo flag mới (kèm variants)

    DRAFT --> DRAFT : Sửa variants, đổi flag_type\n(chỉ khi chưa có rule ở bất kỳ env nào)
    DRAFT --> ACTIVE : Kích hoạt định nghĩa\nSDK bắt đầu nhận flag này
    DRAFT --> ARCHIVED : [v4.5] Bỏ dở\nCleanup Center lưu trữ STALE_DRAFT

    ACTIVE --> ACTIVE : Bật/tắt theo TỪNG environment\n(FlagEnvConfig.is_enabled)
    ACTIVE --> ARCHIVED : Không còn dùng\nchặn nếu còn lượt đánh giá trong 7 ngày

    ARCHIVED --> ACTIVE : Khôi phục
    ARCHIVED --> [*] : Không bao giờ xóa khỏi DB\nGiữ cho audit trail

    note right of DRAFT
        SDK chưa nhận flag
        Đang định nghĩa variants
        flag_type còn đổi được
    end note

    note right of ACTIVE
        Bật/tắt là việc CỦA TỪNG ENV
        prod tắt, dev bật — hợp lệ
        flag_type KHÔNG đổi được nữa
        Rollout chỉ chạy trên flag ACTIVE
    end note

    note right of ARCHIVED
        Snapshot giữ tombstone {key, archived}
        SDK trả về code default, reason = DISABLED
        Lịch sử và audit giữ nguyên
    end note
```

> **[v4.5] Sơ đồ được cưỡng chế, và vòng đời không đổi khi đang rollout.** S2 chỉ cho đúng các mũi tên ở trên; không có đường quay về DRAFT (flag đã từng ACTIVE thì code của khách đã đọc nó với đúng `flag_type` đó) ⇒ 422. Đổi vòng đời (bất kỳ chiều nào) hoặc `stickiness_attribute` khi flag còn session sống ở bất kỳ env nào ⇒ 409 `ROLLOUT_IN_PROGRESS` kèm `resourceId` của rollout (S2 kiểm dưới khoá environment). Chiều ngược lại: `track` (§8.5) chỉ nhận flag ACTIVE — kiểm TRƯỚC lối tắt "đã gắn nhãn", vì nhãn của rollout trước còn lại là trạng thái bình thường — và S1 từ chối tạo rollout cho flag không ACTIVE (422) trước khi probe. Các kiểm tra đó đóng hai phía của race "archive ↔ tạo rollout". **[v4.6]** DRAFT không vào snapshot — SDK trả `FLAG_NOT_FOUND`, OFREP 404; mọi lần ghi lên flag DRAFT vẫn tăng version và ghi outbox với delta `{ absentFlagKey }` (§9 `flagAbsent`). Thử rule khi còn DRAFT: Flag Evaluation Tester đọc snapshot KÈM DRAFT, chỉ ở server. Đổi vòng đời hay stickiness cần MAINTAINER và luôn cần xác nhận hai bước (§8.4) — cả hai tác động MỌI environment (ARCHIVED là tombstone ở cả production; đổi stickiness băm lại mọi người dùng). **[v4.9]** ACTIVE → ARCHIVED bị chặn khi flag còn lượt đánh giá — MỌI variant, kể cả `__disabled__` và `__error__` — trong 7 ngày gần nhất (`STALE_FLAG_THRESHOLDS.archiveGuardDays`) ⇒ 409 `FLAG_RECENTLY_EVALUATED`. Phép kiểm chạy SAU optimistic lock, sau kiểm mũi tên của sơ đồ và sau kiểm rollout sống: một flag vừa bị người khác sửa phải nhận 409 `OPTIMISTIC_LOCK`, không phải một lý do khác. Archive ghi audit `flag.archived`; archive HÀNG LOẠT (`POST …/flags/bulk-archive`, tối đa 20 flag mỗi lô) xác nhận bằng gõ lại TÊN PROJECT, không phải số lượng (§8.4).

**Phát hiện và dọn flag chết [vá B15]** — dựa trên `FlagEvaluationStat`:

| Cảnh báo | Điều kiện | Đề xuất trên Portal |
| -------- | --------- | ------------------- |
| `UNUSED` | **[v4.9]** `ACTIVE`, không `permanent`, `asOf − max(activated_at, telemetryStartedAt) ≥ 30 ngày`, và 0 lượt đánh giá trong cửa sổ đó. Mốc `telemetryStartedAt` (hàng stats đầu tiên của environment) là thứ giữ cho một environment vừa bật telemetry không tố mọi flag của nó là đã chết | "Code có thể đã bỏ flag này. Archive?" |
| `SETTLED` | **[v4.9]** `ACTIVE`, không `permanent`, MỘT variant duy nhất (không phải `__error__`) nhận 100% lượt suốt 14 ngày ở mọi env, với ít nhất `STALE_FLAG_THRESHOLDS.settledMinEvals` = 100 lượt trong cửa sổ, và mốc `max(activated_at, telemetryStartedAt)` đã cách đây ≥ 14 ngày — vài lượt lẻ cùng rơi vào một variant chưa nói được flag đã ổn định | "Flag đã ổn định ở nhánh `on`. Xóa nhánh điều kiện trong code rồi archive." |
| `STALE_DRAFT` | `DRAFT` quá 30 ngày, chưa từng ACTIVE (`activated_at` còn NULL) | "Flag bỏ dở?" |
| `ORPHAN_RULE` | Rule hoặc default trỏ tới variant không tồn tại, hoặc trỏ sang variant của flag KHÁC | Lỗi cấu hình ở nội dung request — 422, không retryable. Sửa `serve` hoặc `default_variant_id` |
| `VARIANT_IN_USE` | Xoá variant còn được rule/default tham chiếu | Request đúng, trạng thái xung đột — 409, **retryable**: gỡ rule đang trỏ tới nó rồi thử lại. Chiều thứ hai của §6.7, v3 chỉ có chiều thứ nhất |

> Đây chính là bước **cleanup** trong vòng đời feature flag mà đề cương đã liệt kê nhưng thiết kế v2 chưa hiện thực. Nợ kỹ thuật do flag chết là vấn đề được ghi nhận rộng rãi trong thực tiễn; cơ chế trên biến nó thành thứ đo được và hành động được. **[v4.9]** Cột `permanent` miễn cho flag khỏi CẢ `UNUSED` lẫn `SETTLED` — một kill-switch vận hành dài hạn đúng là không bao giờ nên bị archive — và đặt được qua `POST /flags` hoặc `PATCH /flags/:flagId` ở mức DEVELOPER. Nó KHÔNG miễn chốt `FLAG_RECENTLY_EVALUATED`: hai thứ trả lời hai câu hỏi khác nhau (`permanent` = có nên đề xuất dọn hay không; chốt archive = code có còn gọi nó hay không).

### 6.8 `udp-openfeature` (trong kho: `@udp/openfeature-provider`) — package chạy trong ứng dụng của khách [NEW v4]

Mọi thành phần lớn của UDP đều có mục đặc tả riêng, trừ đúng cái mang đóng góp **C1** vào ứng dụng của developer. Trước v4, package này chỉ xuất hiện dưới dạng một dòng trong cây thư mục §3.1 và vài lần `import` trong code mẫu §6.1, §6.6 và §11 — tức là thứ khó nhất phải viết lại không có thiết kế. Mục này lấp chỗ đó.

**Vì sao nó xứng đáng có mục riêng:** đây là phần **duy nhất** của hệ thống chạy trong tiến trình của người khác. Một bug ở đây làm sập ứng dụng của khách, không phải control plane của UDP. Nó cũng là nơi ba yêu cầu mâu thuẫn nhau gặp nhau: đánh giá dưới 1ms, luôn có câu trả lời kể cả khi mất mạng, và không bao giờ trả sai giá trị.

#### Bốn thành phần

| Thành phần | Trách nhiệm | Dùng ở đâu |
| ---------- | ----------- | ---------- |
| `UDPFeatureFlagProvider` | Provider theo spec OpenFeature cho **SERVER key**: tải snapshot, giữ cache, nhận delta qua SSE, đánh giá tại chỗ bằng `@udp/flag-evaluator` | Backend Node.js của developer |
| Provider web | **Không tự viết.** Là `@openfeature/ofrep-web-provider` chuẩn, chỉ cấu hình `baseUrl` và header key (§6.1) | Trình duyệt, mobile |
| `UDPRequestLabelHook` | Ghi `flagKey → variant` của **tracked flag** vào request store | Bắt buộc cho C1 — **[v4.7]** provider TỰ gắn (`provider.hooks`), developer không cài |
| `udpMetricsMiddleware` | Mở request store bằng `AsyncLocalStorage`, phát metric có nhãn `ff` khi response kết thúc | Bắt buộc cho C1 — **[v4.7]** subpath `udp-openfeature/metrics` (prom-client là peer tuỳ chọn) |

#### Máy trạng thái của cache — nguồn của mọi event OpenFeature

```mermaid
stateDiagram-v2
    [*] --> INIT : setProviderAndWait()
    INIT --> READY : snapshot đầu tiên về, phát PROVIDER_READY
    INIT --> ERROR : [v4.7] quá initTimeoutMs hoặc 401, initialize() NÉM, SDK phát PROVIDER_ERROR
    ERROR --> READY : có snapshot (provider vẫn thử nền) hoặc khoá được nhận lại, phát PROVIDER_READY

    READY --> READY : áp delta liên tục, phát PROVIDER_CONFIGURATION_CHANGED kèm flagsChanged
    READY --> RESYNC : hổng con trỏ, lệch config_hash, dữ liệu sai hình, event lạ
    RESYNC --> READY : snapshot mới, con trỏ đặt lại

    READY --> DEGRADED : 3 lần SSE hỏng liên tiếp, polling. NỘI BỘ, không phát event
    DEGRADED --> READY : SSE nối lại
    DEGRADED --> STALE : polling cũng hỏng quá staleAfterSeconds, phát PROVIDER_STALE
    STALE --> READY : xác nhận tươi lại được (byte của stream, 200/304 của poll)
    READY --> STALE : [v4.7] không xác nhận tươi quá staleAfterSeconds, kể cả khi chưa DEGRADED
    READY --> ERROR : [v4.7] 401 (khoá thu hồi), phát PROVIDER_ERROR, vẫn phục vụ cache

    note right of STALE
        FAIL-STATIC: vẫn trả cache cuối cùng,
        kèm flagMetadata.stale = true.
        KHÔNG ném lỗi, KHÔNG trả code default —
        ứng dụng của khách phải tiếp tục chạy đúng.
    end note
```

**Nguyên tắc chi phối toàn bộ máy trạng thái:** trạng thái xấu nhất là **cũ**, không bao giờ là **sai** và không bao giờ là **sập**. Đây là ADR-05 áp cho phía client: đúng nhờ cache bền vững, nhanh nhờ SSE.

**Luật phía provider khi đọc stream [v4.1]** — thiếu chúng thì máy trạng thái trên không hiện thực được chỉ từ tài liệu:

- **RESYNC** = `GET /sdk/config` **không** kèm `If-None-Match`, hoặc mở stream mới **không** con trỏ. ETag là số đếm chứ không phải checksum, nên RESYNC kèm `If-None-Match` sẽ nhận 304 "xác nhận" đúng cái cache đang hỏng. **[v4.7]** Provider chọn stream không con trỏ (§6.3); cờ RESYNC giữ tới khi áp được một `snapshot`, trong lúc đó poll cũng không gửi `If-None-Match`. Con trỏ là version ĐÃ ÁP, không phải `id` cuối nhận được — event không áp được không làm con trỏ tiến.
- `configHash` rỗng nghĩa là environment **chưa có mốc** (chưa từng bị ghi) — không phải lệch; coi nó là lệch thì RESYNC vô tận.
- `flag_changed` có `toVersion ≤ con trỏ` ⇒ bỏ qua (đến trễ hoặc trùng); `fromVersion ≠ con trỏ` ⇒ RESYNC.
- `snapshot` luôn thay cache, **kể cả khi version thấp hơn con trỏ** — đó là environment bị restore, và server đã đối chiếu với database trước khi gửi.
- Event lạ, hoặc phần tử `changes[]` có `kind` lạ ⇒ RESYNC, không bỏ qua im lặng.
- **[v4.7]** `PROVIDER_CONFIGURATION_CHANGED.flagsChanged` = các key có entry THẬT SỰ đổi — so entry chuẩn hoá theo key giữa cache cũ và mới, cho cả `flag_changed` lẫn `snapshot`; không key nào đổi thì không phát.
- Hash tính theo luật chuẩn hoá ở `SdkConfigResponse` (§9), không phải băm nguyên văn chuỗi nhận được.
- Tôn trọng `retry:` của server khi nối lại.
- **[v4.7]** `applyChange` (áp từng phần tử của `changes[]`) và `hashVerdict` (luật `""` = chưa có mốc) của `@udp/flag-evaluator` là CÙNG hàm Service 2 dùng, nên I15c đúng bằng cấu trúc; `applyDelta` là vỏ con trỏ phía provider (bỏ qua `toVersion ≤ con trỏ`, `gap`, kiểm hash). Dữ liệu dây sai hình (`parseSdkConfig`/`parseSdkDelta`) ⇒ RESYNC, không ném. Snapshot có hash lệch vẫn thay cache (server là sự thật) nhưng báo chẩn đoán qua `logger`.

#### Cấu hình, và giá trị mặc định phải an toàn

```typescript
interface UDPProviderOptions {
  host: string;
  /** Suy ra project và environment. KHÔNG có tham số projectId (ADR-03) */
  sdkKey: string;

  // [v4.6] KHÔNG có `stickinessFallback`: luật sticky cứng trong lõi (§6.5) — một
  // tuỳ chọn ở provider mà OFREP không có là I26 vỡ bằng cấu hình.
  // [v4.7] KHÔNG có `anonymousFallback`: "sticky-session" cần nguồn session mà provider
  // phía server không có (§16); khách vô danh luôn "skip" ở rule distribution (§6.4).

  /** Bao lâu không xác nhận được cấu hình còn tươi thì phát PROVIDER_STALE. Mặc định 300s.
   *  [v4.7] Phải lớn hơn thời hạn nhịp tim (50s) và pollingIntervalMs — không thì RangeError */
  staleAfterSeconds?: number;
  /** Chu kỳ polling khi SSE hỏng, và chu kỳ thử lại khi khoá bị từ chối. Mặc định 30s */
  pollingIntervalMs?: number;
  /** Số lần SSE hỏng liên tiếp trước khi chuyển polling. Mặc định 3 */
  sseFailuresBeforeFallback?: number;
  /** [v4.7] initialize() chờ snapshot đầu tới chừng này rồi NÉM (thay "N lần thử"). Mặc định 10 000 */
  initTimeoutMs?: number;
  /** [v4.7] Thay `fetch` (proxy, agent tuỳ biến) */
  fetch?: typeof fetch;
  /** [v4.7] Chẩn đoán (RESYNC, DEGRADED, 401, hash snapshot lệch) ở mức warn; mặc định im lặng.
   *  Mọi tuỳ chọn số được kiểm lúc dựng: không dương/NaN ⇒ RangeError (backoff 0 là vòng NÓNG) */
  logger?: Pick<Logger, "warn">;

  /** [v4.9] Báo cáo số lượt đánh giá về `POST /sdk/stats` mỗi 60 s ± 10%. Mặc định true */
  reportStats?: boolean;
}
```

> **Vì sao không có tùy chọn "fail-closed":** một số hệ feature flag cho phép ném lỗi khi mất kết nối. UDP cố tình **không** cho, vì flag thường bọc đường đi chính của ứng dụng; fail-closed biến một sự cố của UDP thành một sự cố của khách. Đây là quyết định, không phải thiếu sót, và ghi ở §16.

#### Đóng gói, phụ thuộc, và cách kiểm [v4.7]

- **Phụ thuộc runtime** (trong monorepo; gói phát hành GÓP chúng vào bundle — [v4.8]) chỉ `@udp/flag-evaluator`, `@udp/shared-types` và `@udp/config/constants` (design-lint cưỡng chế). `@openfeature/server-sdk` (và `@openfeature/core`) cùng `prom-client` là **peerDependencies**: một bản prom-client riêng của provider sẽ đăng ký histogram vào registry KHÁC với `/metrics` của ứng dụng — series biến mất im lặng. prom-client là peer TUỲ CHỌN: entry chính (provider, hook) không import nó; middleware ở subpath `/metrics`.
- **Bên trong:** parser SSE tự viết theo WHATWG (CR/LF/CRLF cắt giữa chunk, BOM, `retry:`; tuyến tính theo độ dài dòng — snapshot là MỘT dòng — và có trần `PROVIDER.maxSseLineChars`) — thư viện `eventsource` đòi Node ≥ 22.12 và che mất việc tự quản nối lại; `Transport` tách mạng khỏi vòng đồng bộ; `ConfigStore` thuần giữ snapshot, bản đã dựng (một lần mỗi version), con trỏ, `trackedFlags`; `Synchronizer` là vòng đồng bộ §6.3. Timer chờ init KHÔNG `unref` (mọi timer của vòng đồng bộ thì có): khi Service 2 không tới được, nó là thứ duy nhất giữ event loop trong lúc `await setProviderAndWait` — QA bắt được bản đầu làm Node thoát giữa lúc khởi động (ESM mã 13). `requestStore` là MỘT store toàn tiến trình (`Symbol.for`), để hai bản module (bundle tách entry, cài lồng) không làm mất nhãn `ff` im lặng. Entry chính chỉ xuất `UDPFeatureFlagProvider`, `UDPRequestLabelHook`, `requestStore` và kiểu của chúng.
- **Đánh giá:** `resolve*Evaluation` = `evaluate(prepared, key, context, { expectedType })` của lõi; context theo ngữ nghĩa JSON như OFREP nhận qua dây (I26): `Date` ở mọi độ sâu ⇒ chuỗi ISO, `NaN`/`Infinity` ⇒ `null`, khoá mang `undefined` bị bỏ; DISABLED ⇒ default trong code; `flagMetadata` chỉ có `ruleId`, `archived`, `stale` khi đúng; trước khi có dữ liệu ⇒ `PROVIDER_NOT_READY`.
- **[v4.9] Telemetry (`reportStats`, mặc định bật):** bộ đếm HAI TẦNG `Map<flagKey, Map<variant, number>>` — không nối chuỗi khoá nên đường nóng không cấp phát gì mỗi lượt đánh giá (ngưỡng hồi quy R21 nằm ở sổ nợ `E3-stats`); trần `SDK_STATS.report.maxPendingEntries` = 10 000 cặp (flag, variant), đầy thì NGỪNG đếm chứ không đẩy bộ nhớ của ứng dụng khách; mỗi 60 giây ± 10% gửi tối đa 2 000 mục một lô, và KHÔNG gửi request nào khi bộ đếm rỗng. Phân loại phản hồi (V7): 400 và 413 ⇒ lô sai dạng, bỏ và ghi warn; 401 và 403 ⇒ khoá bị từ chối, bỏ lô và ngừng báo cáo tới khi khoá được nhận lại; 404 và 405 ⇒ Service 2 chưa có endpoint (bản cũ), ngừng hẳn trong phiên; 429 ⇒ bỏ lô, không xếp hàng (kỳ sau đã có số mới); 5xx, quá hạn hay lỗi mạng ⇒ cũng BỎ lô. Đó là **at-most-once**: không số đếm nào được gửi hai lần, vì đếm trùng biến một flag đã chết thành một flag trông như còn sống — một kết luận SAI, trong khi đếm thiếu chỉ làm chốt archive dễ dãi hơn.
- **Kiểm:** đơn vị với transport giả (I15a, I18, polling, STALE, 401, watchdog, I33 fuzz trên cấu hình THẬT và event rác sau READY qua SDK thật), transport trên mạng thật cục bộ (hố đen giữ header, `/sdk/config` treo), tiến trình con kiểm init không làm Node thoát và tích hợp với Service 2 thật ở tiến trình con (`CHANGEFEED_MODE=delta`: I15c, I26 qua provider, thu hồi khoá, I34).
- **[v4.8] Đóng gói:** constructor công khai MỘT tham số; chỗ tiêm test ở `src/internals.ts` (đọc-và-xoá khe ở lệnh ĐẦU của constructor — constructor ném vẫn không để khe cho provider sau), subpath `./testing` CHỈ trong monorepo (`createProviderForTesting`, `InMemoryTransport`, `ScriptedStream`, `ConfigStore`, dựng dữ liệu). `pnpm pack` đọc `publishConfig` — nơi khai cả **hình dạng** lẫn **ĐỊNH DANH** của bản phát hành: chỉ `.` và `./metrics` → `dist/*.js` + `dist/types/*.d.ts`; esbuild 0.28.2 ghim, ESM `node20`, `splitting` (một chunk chung ⇒ một `requestStore`), `@udp/*` + zod + murmurhash3js GÓP VÀO bundle, peer và `node:*` để ngoài, `dist/THIRD_PARTY_NOTICES`; `.d.ts` chỉ những file đi tới được từ hai entry (không import `@udp/*`). `dependencies` RỖNG, `@udp/*` ở devDependencies (design-lint cưỡng chế). Test tiêu thụ: tarball → ứng dụng khách trong thư mục tạm (peer liên kết junction, không mạng) — tarball sạch, cả hai entry chạy thật và dùng chung store, kiểu typecheck với `skipLibCheck: false`, probe init trên bundle.
- **[v4.12, Plan #62] Tên phát hành là `udp-openfeature`, không phải tên trong kho.** Scope `@udp` **không bao giờ lấy được**: npm đã có package `udp@1.0.0`, và org với package dùng chung một không gian tên. Nên `@udp/*` là namespace **CỦA KHO** — không gói nào của nó cài được từ registry nào — và tên công khai khai đúng MỘT chỗ: `publishConfig.name`. Nó **trùng y hệt** tên gói Python trên PyPI: một tên, hai registry, một số version — nhưng đó là một **quy ước của UDP**, không phải thứ registry bảo đảm: hai registry không liên thông, nên mỗi trang gói phải trỏ sang trang kia kèm tên registry. Bốn chỗ nói tên này — `publishConfig.name`, `PROVIDER_PUBLIC_NAME` của Golden Path, `[project].name` của `pyproject.toml`, và mọi bề mặt Portal — được một ô của `package-boundaries.test.ts` giữ không trôi khỏi nhau, cùng kỷ luật với ghim version và ghim digest.
- **[v4.12, Plan #62] Artifact phát hành là một DẪN XUẤT của `publishConfig`, và nó có hợp đồng.** `pnpm pack` áp `publishConfig` nhưng **không** xoá `@udp/*`: nó đổi `workspace:*` thành version cục bộ (`"@udp/config": "0.1.0"`), nên manifest sẽ trỏ tới sáu gói không tồn tại trên npm; và nó giữ `scripts` (bảo người đọc trang gói chạy `tsx scripts/build.ts`, một tệp không có trong tarball). `publishConfig.devDependencies: {}` không vá được — pnpm 9.12.0 chỉ nâng một tập khoá biết trước. Nên `scripts/pack.ts` làm năm bước: build → `pnpm pack` → xoá `@udp/*` và `scripts` → `npm pack` → **khẳng định hợp đồng và NÉM nếu lệch** (đúng ba tệp ở gốc `package.json`/`LICENSE`/`README.md`, mọi tệp khác dưới `dist/`, có `THIRD_PARTY_NOTICES`, không `.map`, manifest không `private`/`publishConfig`/`scripts`/`@udp/*`, `main` và `types` trỏ `dist/`, `exports` đúng `.` và `./metrics`, **`name` bằng `publishConfig.name`**, và **không tệp `.js`/`.d.ts`/`.md` nào trong tarball còn chuỗi `@udp/`**). Bước xoá không phải nguồn sự thật thứ hai: `publishConfig` vẫn là nơi duy nhất KHAI hình dạng, đây là một phép xoá theo luật đã khai và kết quả được khẳng định. `files` vẫn đúng `["dist"]` — `LICENSE` và `README.md` vào tarball bằng **luật của npm/pnpm**, không bằng khai báo (`NOTICE` thì **không** tự vào, nên nó phải khai tường minh nếu một ngày cần). Hợp đồng nằm trong script chứ không chỉ trong một ô test vì nó là thứ **chặn** một lượt publish: `pnpm pack` thành công cả khi `dist/` thiếu, và `npm publish --dry-run` không bắt `private: true` (phép kiểm đó nằm sau nhánh `if (!dryRun)`).
- **[v4.12, Plan #62] `THIRD_PARTY_NOTICES` được cưỡng chế khớp bundle.** `INLINED` vẫn là một hằng **khai tường minh** (để việc thêm một thư viện vào bundle là một quyết định nhìn thấy được), nhưng `scripts/build.ts` nay bật `metafile` của esbuild, suy tập package bên thứ ba **thật sự** vào bundle, và **ném** nếu nó khác `INLINED` — kèm tên gói lạ. Không có ô này thì một `import` mới ở `@udp/flag-evaluator` góp một thư viện thứ ba vào bundle mà notices vẫn hai mục, và artifact phát hành vi phạm điều khoản attribution của chính Apache-2.0 mà nó khai.
- **[v4.12, Plan #62] Phát hành:** cả hai gói phát hành bằng **trusted publishing (OIDC)**, không token dài hạn nào — `.github/workflows/publish.yml` theo tag `sdk-v*`, năm job (`gate` → `build-npm`/`build-pypi` → `npm` → `pypi`), hai environment `release-npm`/`release-pypi` làm chốt duyệt tay, npm có provenance (`--provenance` khai tường minh để thiếu `id-token: write` là đỏ TRƯỚC khi gửi gì đi) và PyPI có attestation PEP 740. `gate` **không** chạy lại bộ test (hai bộ test của hai gói có ô cần database thật, và ô chéo ngôn ngữ bỏ qua im lặng khi thiếu `.venv`) mà khẳng định `ci.yml` **đã xanh trên đúng commit được tag**, cộng ba cổng đọc tệp và `sdk-version.ts` (version của tag = version của **cả hai** manifest; hai gói đi **lockstep**). Artifact npm do `packages/openfeature-provider/scripts/pack.ts` dựng — cùng script mà test tiêu thụ dùng, nên thứ được kiểm là thứ được phát hành. `publish.yml` **không** có `workflow_dispatch`: lượt diễn tập là một tệp RIÊNG (`publish-rehearsal.yml`, không `id-token`), vì cả hai registry ràng trusted publisher vào **tên tệp workflow** nên tính chất "không chạy tay nào phát hành thật" do registry bảo đảm, không do một `if:`. Giấy phép: **Apache-2.0**, một tệp `LICENSE` trên **mỗi gói** (không ở gốc repo — đợt này phát hành đúng hai gói, phần còn lại của nền tảng không phát hành ở đâu cả).
- **Chưa làm:** một lượt publish **thật**. npm không cho đăng ký trusted publisher cho gói chưa tồn tại, nên còn một lượt `npm publish` bootstrap bằng tay cộng việc tích **Allowed actions: `npm publish`** (cấu hình tạo từ 03/09/2026 mặc định chỉ cho `npm stage publish`); PyPI thì có pending publisher nên không cần bước tay nào. Sổ nợ: `sdk-publish-real`.

#### `trackedFlags` lan truyền thế nào

Đây là mắt xích mà §6.6 và §7.7 đều dựa vào nhưng chưa mục nào mô tả đầy đủ:

1. Service 1 tạo `RolloutSession` scope `FLAG_LEVEL` → gọi `POST /internal/rollouts/:id/track` của Service 2 (§9); **[v4.4]** Service 3 gọi lại ở probe pha 2 nếu flag của một session PENDING chưa được gắn nhãn (S1 chết giữa INSERT và `track`)
2. Service 2 thêm `flagKey` vào tập tracked của environment, **tăng `config_version` trong cùng transaction** như mọi thay đổi khác (ADR-05), rồi đẩy xuống SDK qua stream (§6.3: phần tử `kind: "trackedFlags"` trong `flag_changed`, hoặc `snapshot`)
3. Provider nhận event, cập nhật `provider.trackedFlags` — một `Set` trong bộ nhớ (**[v4.7]** sửa TẠI CHỖ — hook giữ cùng một `Set` suốt đời provider; giữ nguyên khi STALE)
4. `UDPRequestLabelHook` đọc `Set` đó ở mỗi lần đánh giá; flag không nằm trong đó thì **không gắn nhãn**, nên cardinality có trần cứng
5. Rollout kết thúc → `untrack` → nhãn ngừng được sinh

**[v4.3] Lưu ở đâu và ai gỡ.** Tập tracked là các hàng `flag_env_configs.is_tracked = true` của environment; câu lệnh snapshot đọc nó cùng lúc với cấu hình flag, sắp `COLLATE "C"` (collation `en_US` bỏ qua dấu `-` trong key nên sắp khác phép so của JS). Đổi tập là một lần ghi ADR-05 với `change_type` `rollout.tracked`/`rollout.untracked`, payload là cả tập. Service 3 gọi `untrack` ngay khi đóng session, và một lưới quét định kỳ theo CONFIG (`POST /internal/flag-envs/:id/untrack`) gỡ những flag còn tracked mà không còn rollout chạy — lưới này bắt được lần gọi hỏng vì S2 chết (đúng ca kill-switch) và session bị xoá trước khi kịp gỡ. `untrack` luôn bỏ qua khi config còn session đang chạy: lệnh gỡ tới muộn của rollout cũ không được tắt dữ liệu của rollout mới. **[v4.4]** Mỗi flag tối đa MỘT rollout sống, bất kể workload (`idx_one_active_rollout_per_flag`, §2.2): nhãn `ff` theo flag, nên hai rollout cùng flag không tách được bằng metric.

**Ba tính chất bắt buộc:** (a) tập này nằm trong **cùng đường lan truyền** với cấu hình flag, nên nó thừa hưởng mọi bảo đảm của ADR-05 thay vì là một kênh thứ hai phải tự kiểm; (b) developer **không phải cấu hình gì** — nếu phải khai tay thì họ sẽ quên, và C1 mất dữ liệu đúng lúc cần nhất; (c) provider ở trạng thái `STALE` giữ tập tracked cuối cùng, vì ngừng gắn nhãn giữa một rollout còn tệ hơn gắn nhãn thừa.

#### Ranh giới với gói dùng chung

`@udp/flag-evaluator` (§6.5) được **cả** provider này lẫn Service 2 import. Đây là điều kiện của bất biến **I26**: local evaluation và OFREP phải cho cùng `ResolutionDetails`. Nếu provider tự viết lại hàm đánh giá, I26 không thể đúng bằng cấu trúc mà chỉ đúng nhờ may mắn.

#### Bản Python

Cùng bốn thành phần, khác đúng một thứ: cơ chế mang ngữ cảnh theo request là `contextvars` thay vì `AsyncLocalStorage` (§11). Máy trạng thái, tùy chọn cấu hình, giá trị mặc định và ngữ nghĩa fail-static **giống hệt** — đây là điều kiện để nói được rằng "Golden Path phủ Node.js và Python" mà không phải kèm chú thích về khác biệt hành vi.

**[v4.7]** Bản Python là plan riêng sau #26 (§16), dùng lại vector test hash/delta dạng JSON của bản Node.

**[v4.11, Plan #47] Đã hiện thực — `sdks/python` (gói `udp-openfeature` **trên PyPI** — cùng tên với gói npm; Python ≥ 3.11, `openfeature-sdk` 0.10):**

- **Lõi đánh giá viết lại bằng Python** (`udp_openfeature.evaluator`) — không gọi sang Node, nên I26 giữa hai ngôn ngữ phải đúng bằng PHÉP SO, không bằng cấu trúc như giữa SDK Node và OFREP. Những chỗ JavaScript và Python khác nhau được viết tường minh: `Number::toString` của ECMAScript (JSON chuẩn tắc và giá trị sticky), thứ tự chuỗi theo đơn vị mã UTF-16 (sắp khoá, sắp rule), độ dài chuỗi theo UTF-16 (trần 256 của regex), `typeof` (bool không phải số), `JSON.parse` (không `NaN`; số nguyên ngoài ±2⁵³ thành double), murmur3 trên byte UTF-8 của chuỗi NFC (surrogate lẻ ⇒ U+FFFD như `TextEncoder`), và regex: một parser theo ngữ pháp ECMAScript cờ `u` vừa KIỂM (nhận đúng tập pattern `new RegExp` nhận) vừa DỊCH sang `re` cùng nghĩa (`\d \w \s . $ \B`, `\S` trong lớp ký tự, `[^]`, cặp thay thế viết bằng hai escape `\u` liền nhau…). Pattern ngoài ngữ pháp khả chuyển bị từ chối ở CẢ HAI phía (D-P35).
- **Tương đương được kiểm ba tầng.** (1) `packages/flag-evaluator/conformance/vectors.json` do CHÍNH lõi Node sinh (`pnpm --filter @udp/flag-evaluator conformance`; test Node giữ tệp không trôi khỏi mã): bucket, JSON chuẩn tắc, `config_hash`, 98 ca đánh giá, kết cục áp delta, 639 pattern regex (cả hợp lệ lẫn không, mỗi pattern sáu chuỗi) và các giá trị mặc định của provider — bản Python chạy qua đúng tệp đó. (2) Đợt dò 20 000 pattern ngẫu nhiên: 0 khác biệt (bắt được và sửa một: `\B` của `re` không khớp chuỗi rỗng). (3) `packages/openfeature-provider/tests/python-parity.test.ts`: Service 2 THẬT (`CHANGEFEED_MODE=delta`) + provider Python ở tiến trình con — I15c (cache dựng bằng delta trùng hash `/sdk/config`, không một lần RESYNC) và I26 (`get_string_details` của SDK OpenFeature Python so với OFREP trên cấu hình và context ngẫu nhiên qua route ghi thật).
- **Provider** (`UDPFeatureFlagProvider(AbstractProvider)`): cùng bốn thành phần và cùng máy trạng thái với bản Node (parser SSE WHATWG tuyến tính theo độ dài dòng, `Transport` phân loại mọi phản hồi, `ConfigStore`, `Synchronizer`), cùng tuỳ chọn (tên `snake_case`) và cùng mặc định — kiểm với phần `defaults` của tệp vector. Khác cơ chế chạy: luồng nền daemon thay event loop (daemon = `unref`: ứng dụng thoát được dù quên `api.shutdown()` — test tiến trình con), một khoá cho mọi thay đổi trạng thái của ba luồng (stream, polling, kiểm STALE), `Cancel` thay `AbortSignal` (đóng socket đang chặn). `connection_factory` thay `fetch`; `logger` mặc định là logger `udp_openfeature` với `NullHandler` (im lặng tới khi ứng dụng cấu hình logging). Telemetry `report_stats` cùng luật V7 (at-most-once).
- **Kiểu NUMBER.** OpenFeature Python tách `integer`/`float`: `float` nhận mọi số hữu hạn; `integer` chỉ nhận số nguyên — `2.5` ⇒ `TYPE_MISMATCH`, không làm tròn im lặng.
- **Nhãn `ff`:** `request_store` là MỘT `ContextVar` của module (không có tham số `picks` — developer không cấu hình gì, tính chất b); `UDPMetricsMiddleware` (ASGI) và `UDPMetricsWSGIMiddleware` (WSGI) ở `udp_openfeature.metrics`, `prometheus-client` là extra `metrics` (như prom-client là peer tuỳ chọn). Cùng tên metric, bộ nhãn và bucket với bản Node — test đọc `metrics.ts` để so.
- **Cổng:** job CI `python` (ruff, `ruff format --check`, mypy `--strict`, pytest trên Python 3.11 — bản sàn); job `test` dựng `sdks/python/.venv` cho phép kiểm chéo ngôn ngữ. **[v4.12, Plan #62]** Và trên đường phát hành: `twine check --strict` (không cờ `--strict` thì `twine check` **exit 0** dù thiếu `long_description`) cộng bốn phép kiểm giấy phép nằm TRONG artifact — `License-Expression`, `License-File`, `*.dist-info/licenses/LICENSE` trong wheel, `/LICENSE` trong sdist. Bốn phép kiểm đó là chỗ **duy nhất** bắt được một wheel tuyên bố Apache-2.0 mà không mang giấy phép: xoá tệp `LICENSE` thì build vẫn **exit 0** và `twine check --strict` vẫn **PASSED**.

#### Bất biến của package

Hai bất biến riêng của package được định nghĩa đầy đủ ở **§13.3** cùng mọi bất biến khác, để không có hai nguồn sự thật cho cùng một mệnh đề:

- **I33** — đánh giá không bao giờ ném lỗi ra ứng dụng của khách
- **I34** — fail-static giữ đúng giá trị cuối và hội tụ sau khi hồi phục

Ngoài ra package chịu chung **I26** (local evaluation và OFREP cho cùng kết quả), cùng **I15a**, **I15c** và **I18** (áp delta và quy tắc rơi tầng), vì nó là một trong hai bên hiện thực đường lan truyền của ADR-05.

---

## 7. Progressive Delivery Design

> Toàn bộ mục này tuân theo **ADR-01**: với mỗi rollout chỉ tồn tại **đúng một control loop** và **đúng một bên ghi vào Kubernetes**.

### 7.1 Reconciliation Loop (Service 3) — lease, fencing và phân tích tách khỏi dwell [vá B5, ADR-05; v4 viết lại]

**Bốn lỗi của v3 được sửa ở đây:**

| Lỗi v3 | Hậu quả | v4 |
| ------ | ------- | -- |
| SQL claim chỉ lấy `PENDING, IN_PROGRESS` trong khi `findReconcilable` gồm cả `PAUSED` | Session PAUSED **không bao giờ được claim** ⇒ intent RESUME/ROLLBACK trên session đang PAUSED không bao giờ chạy | Claim gồm `PAUSED` |
| `if (secondsSinceLastStep < stepIntervalSeconds) return;` đứng **trước** `decide()` | Sau mỗi promote không có phép đo nào trong 5 phút; với `maxConsecutiveBreaches = 2`, MTTD tối thiểu 10 phút — tự phá lập luận "rollback trong một vòng SSE" và làm E5 vô nghĩa | `analysis_interval_seconds` (30s) tách khỏi `step_interval_seconds` (dwell trước khi promote). Breach kiểm mỗi vòng phân tích; promote chỉ khi đủ dwell |
| Side effect (PATCH S2, promote Argo) chạy **trước** `updateIfVersion` | Worker tỉnh muộn sau GC pause bật lại 30% cho tính năng vừa bị rollback rồi mới bị DB từ chối | Fence kiểm lease **trước** side effect; side effect mang `expectedVersion` (`If-Match` sang S2; đọc `status.currentStepIndex` trước khi promote Argo) |
| `renewLease` thất bại bị bỏ qua | Worker mất lease vẫn tiếp tục apply | `renewLease` 0 row ⇒ `fence.abort()` ⇒ mọi bước sau ném lỗi. **[v4.2]** Riêng renew NÉM (database chập chờn) thì thử lại sớm (`ROLLOUT_LEASE.renewErrorRetryMs`) và chỉ abort khi quá thời gian sống của lease kể từ lần gia hạn thành công cuối — bỏ một rollback đang chạy vì một round trip hỏng là cái giá không đáng, và `If-Match` + `updateIfVersion` vẫn là hai lưới cứng phía sau. Khi tắt service, fence của các session đang giữ đóng với lý do `shutdown` và lease được NHẢ để replica khác nhận ngay |

```typescript
const LOOP_INTERVAL_MS = 5_000;   // KHOẢNG NGHỈ giữa hai vòng quét, không phải chu kỳ: vòng kế bắt đầu 5s sau khi vòng trước xong;
                                  // mỗi session tự quyết theo analysis_interval_seconds của nó. Số session xử lý đồng thời
                                  // trong một vòng chặn theo pool (ROLLOUT_POOL_HEADROOM) [v4.2]

async function reconcileTick() {
  const candidates = await rolloutSessionRepo.findReconcilable();
  // WHERE status IN ('PENDING','IN_PROGRESS','PAUSED') AND (claimed_until IS NULL OR claimed_until < now())
  await Promise.allSettled(candidates.map(reconcileOne));
}

async function reconcileOne(sessionId: string) {
  // Giành quyền bằng LEASE (ADR-05). Replica khác đang giữ thì bỏ qua ngay, không chờ.
  const session = await rolloutSessionRepo.claim(sessionId, { workerId: WORKER_ID, leaseSeconds: 60 });
  if (!session) return;

  // Fence: mọi side effect phải qua fence.assert(); renew thất bại ⇒ abort
  const fence = new Fence(session.id, session.version, WORKER_ID);
  const renew = setInterval(async () => {
    const ok = await rolloutSessionRepo.renewLease(session.id, WORKER_ID, 60);
    // UPDATE ... WHERE id = $1 AND claimed_by = $me AND claimed_until > now()  → 0 row = đã mất lease
    if (!ok) fence.abort("lease lost");
  }, 20_000);

  try {
    // 1. Ý định của người dùng luôn được xử lý TRƯỚC phân tích metrics — kể cả khi PAUSED
    const intent = await rolloutEventRepo.findUnprocessedIntent(session.id);
    if (intent) return applyIntent(session, intent, fence);
    if (session.status === "PAUSED") return;
    // 2. Hết hạn tổng thể — kiểm TRƯỚC nhánh PAUSED/PENDING [v4.2]: không thì session chưa bao giờ
    //    bắt đầu được (thiếu cấu hình, HOLD mỗi vòng) hay đang tạm dừng sẽ sống mãi. EXPIRED revert về
    //    baseline nếu đã từng áp bậc; PENDING thì chỉ đóng, không PATCH, không DeploymentEvent.
    if (age(session) > session.maxDurationSeconds)
      return finish(session, fence, "FAILED", "EXPIRED", "Vượt quá thời gian tối đa cho phép", { revert: session.status !== "PENDING" });
    if (session.status === "PAUSED") return;
    if (session.status === "PENDING") return start(session, fence);   // baseline do S1 ghi lúc tạo [v4.2]; áp bậc đầu

    // 3. Nhịp phân tích — ĐỘC LẬP với dwell time của bậc
    if (secondsSince(session.lastDecision?.at) < session.analysisIntervalSeconds) return;

    // 4. Phân tích metrics ở MỌI vòng — breach được phát hiện sau ≤ analysis_interval, không phải sau step_interval
    const decision = await decide(session, metricsProviderFor(session));
    await rolloutSessionRepo.setLastDecision(session.id, fence, decision);   // cột JSONB, không phải RolloutEvent
    if (decision.decision === "ROLLBACK") return rollback(session, fence, decision.reason, decision.metrics);   // trường tên `decision`, đúng hợp đồng §2.2/§9 [v4.2]
    if (decision.decision === "HOLD") return;

    // 5. PROMOTE chỉ khi đã ở bậc hiện tại đủ lâu
    if (secondsSince(session.lastStepAt) < session.stepIntervalSeconds) return;
    return promote(session, fence, decision.metrics);
  } finally {
    clearInterval(renew);
    await rolloutSessionRepo.releaseLease(session.id, WORKER_ID);
  }
}
```

**Phân tích metrics và ra quyết định** (dùng chung cho `flag-level` và `service-level-udp`; chi tiết thống kê ở §7.4):

```typescript
async function decide(session: RolloutSession, provider: MetricsProvider): Promise<Decision> {
  const win = session.metricWindowSeconds;                    // ≥ 4 × scrape interval (validator ép)
  const canary = targetOf(session);                            // {ff: "key=on"} hoặc {version: new}
  const baseline = baselineOf(session);                        // {ff: "key=off"} hoặc {version: old}

  // [v4] Không đo cho tới khi cửa sổ nằm TRỌN sau bậc mới + độ trễ scrape.
  // Nếu không, phép đo đầu tiên lẫn dữ liệu của bậc trước (SSE ~1s + scrape 15–60s).
  if (now() < session.lastStepAt + win + provider.scrapeLagSeconds)
    return hold("Chờ cửa sổ metric ổn định sau bậc mới");

  const [cReq, cErr, cP99, bReq, bErr] = await Promise.all([
    provider.requestCount(canary, win), provider.errorCount(canary, win), provider.latencyP99(canary, win),
    provider.requestCount(baseline, win), provider.errorCount(baseline, win),
  ]);

  // [QUAN TRỌNG] Không có dữ liệu KHÔNG PHẢI là "không có lỗi".
  if (!cReq.hasData || !cErr.hasData) return hold("Nguồn metrics không trả dữ liệu");

  // Warm-up: quá ít request thì 1 lỗi cũng thành error rate rất cao
  if (cReq.value < session.warmUpRequests)
    return hold(`Mới ${cReq.value}/${session.warmUpRequests} request`);

  const t = session.thresholds;
  const canaryRate = cErr.value / cReq.value;

  // (a) Ngưỡng tuyệt đối — kèm số lỗi tối thiểu, vì ở 100 request độ phân giải là 1%
  let breached = canaryRate > t.errorRate && cErr.value >= (t.minErrors ?? 5);

  // (b) Ngưỡng tương đối so với baseline + kiểm định hai tỉ lệ (§7.4) — lọc nền lỗi sẵn có
  if (t.relativeErrorRate && bReq.hasData && bErr.hasData && bReq.value >= session.warmUpRequests) {
    const baseRate = bErr.value / bReq.value;
    const z = twoProportionZ(cErr.value, cReq.value, bErr.value, bReq.value);
    breached ||= canaryRate > t.relativeErrorRate * baseRate && z > 1.645;   // one-sided, α = 0.05
  }

  // (c) Latency — chỉ khi có dữ liệu
  breached ||= cP99.hasData && cP99.value > t.latencyP99Ms;

  const metrics = snapshot({ cReq, cErr, cP99, bReq, bErr, queries });
  if (!breached) return promoteOk(metrics);                    // streak reset

  // Không rollback ngay ở lần vượt ngưỡng đầu tiên — một spike thoáng qua không nên hủy cả rollout.
  // Chỉ đếm là "liên tiếp" khi hai phép đo cách nhau ≥ một cửa sổ (không chồng lấn) — tính từ lần vượt
  // ĐƯỢC ĐẾM gần nhất (prev.breachAt), KHÔNG từ lần đo ngay trước [v4.2]: nhịp đo (30s) ngắn hơn cửa sổ (60s),
  // nên nối từ prev.at thì mọi lần đo đều "chồng lấn" với lần trước và chuỗi không bao giờ tới 2 — bản v4.1 của
  // đoạn này có đúng lỗi đó, test tích hợp bắt được ngày 12/09/2026. Lần đo chồng lấn: không cộng, không xoá.
  const prev = session.lastDecision;
  const chained = prev?.decision === "HOLD" && prev.breach;
  const anchor = chained ? (prev.breachAt ?? prev.at) : null;
  const streak = !chained ? 1 : now() - anchor >= win ? prev.breachStreak + 1 : prev.breachStreak;
  const breachAt = chained && now() - anchor < win ? anchor : now();
  if (streak >= t.maxConsecutiveBreaches)
    return rollbackDecision(`errorRate ${canaryRate.toFixed(4)} > ngưỡng trong ${streak} lần đo liên tiếp`, metrics);
  return hold(`Vượt ngưỡng lần ${streak}/${t.maxConsecutiveBreaches}, chờ xác nhận`, { breach: true, breachStreak: streak, breachAt, metrics });
}
```

**Ghi kết quả — fence trước side effect, side effect mang version, DB sau:**

```typescript
async function promote(session: RolloutSession, fence: Fence, metrics: MetricSnapshot) {
  const next = Math.min(session.currentTrafficPercentage + session.stepPercent, 100);
  const done = next >= 100;

  // (1) Fence: vẫn còn lease? Nếu không thì dừng TRƯỚC khi chạm cluster/S2.
  fence.assert();

  // (2) Side effect mang expectedVersion — bên nhận từ chối nếu đã có phiên bản mới hơn:
  //     - S2: PATCH /internal/rules/:id với If-Match: "<sessionId>:<version>"; S2 so với RolloutSession.version [v4.1]
  //     - Argo: đọc status.currentStepIndex, chỉ promote nếu == chỉ số mong đợi; patch mang resourceVersion
  const applied = await executor.applyTraffic(session, next, { expectedVersion: session.version });
  if (applied.status === "PRECONDITION_FAILED") return;      // bên khác đã đổi; vòng sau đọc trạng thái quan sát được
  if (applied.status !== "SUCCESS") return holdAndRecord(session, fence, `Không áp dụng được: ${applied.message}`);

  // (3) DB sau cùng, có optimistic lock. Thứ tự này vẫn giữ nguyên tắc v3:
  //     "cluster trước, DB sau" — DB nói 50% trong khi cluster 30% là trạng thái sai nguy hiểm hơn.
  const updated = await rolloutSessionRepo.updateIfVersion(session.id, session.version, {
    currentTrafficPercentage: next,
    status: done ? "DONE" : "IN_PROGRESS",
    lastStepAt: now(),
    version: session.version + 1,
  });
  if (!updated) {
    // Không thể xảy ra nếu (1)(2) đúng — nhưng nếu xảy ra thì cluster và DB đã lệch: alert, vòng sau tự hội tụ từ trạng thái quan sát được
    counters.fencingViolations.inc();   // udp_pd_fencing_violation_total [v4.2] — `metrics` ở đây là MetricSnapshot
    return;
  }
  await rolloutEventRepo.create({
    sessionId: session.id, action: done ? "COMPLETE" : "PROMOTE", isIntent: false,
    trafficPercentage: next, metricSnapshot: metrics, triggeredBy: "AUTO",
  });
}

async function rollback(session, fence, reason, metrics) {
  fence.assert();
  // [v4] Về BASELINE, không phải về 0: flag đã ổn định ở 30% thì rollback không được tắt luôn 30% đó
  const target = session.rolloutScope === "FLAG_LEVEL" ? session.baselinePercentage : 0;
  const applied = await executor.applyTraffic(session, target, { expectedVersion: session.version });
  if (applied.status === "PRECONDITION_FAILED") return;
  if (applied.status !== "SUCCESS") return dependencyDown(session, fence, applied);   // xem §7.6
  await rolloutSessionRepo.updateIfVersion(session.id, session.version, {
    currentTrafficPercentage: target, status: "FAILED", failReason: "AUTO_ROLLBACK", version: session.version + 1,
  });
  await rolloutEventRepo.create({ sessionId: session.id, action: "ROLLBACK", isIntent: false,
    trafficPercentage: target, metricSnapshot: metrics, reason, triggeredBy: "AUTO" });
  await deploymentEventRepo.insert({ eventType: "ROLLBACK", rolloutSessionId: session.id, triggeredBy: "AUTO", ... });
}
```

**Truy vấn giành quyền** — đây là toàn bộ cơ chế điều phối, không cần khóa phân tán bên ngoài:

```sql
UPDATE rollout_sessions
SET claimed_by    = $workerId,
    claimed_until = now() + interval '60 seconds',
    version       = version + 1
WHERE id = (
  SELECT id FROM rollout_sessions
  WHERE id = $sessionId
    AND status IN ('PENDING','IN_PROGRESS','PAUSED')          -- [v4] gồm PAUSED
    AND (claimed_until IS NULL OR claimed_until < now())
  FOR UPDATE SKIP LOCKED
  LIMIT 1
)
RETURNING *;
```

**State-based Reconciliation — theo đúng mô hình controller của Kubernetes:**

- Service 3 đọc DB để biết trạng thái mong muốn — không cần message queue, không có message bị mất
- `RolloutSession` là *desired state* (+ `last_decision` là trạng thái quan sát gần nhất), `RolloutEvent` là *nhật ký chuyển trạng thái* (không ghi mỗi tick)
- Vòng lặp **idempotent**: chạy lại một tick không gây tác dụng phụ khác, vì side effect mang `expectedVersion`
- Bốn lớp chống chạy trùng: **lease** theo session, **fence** trước side effect, **optimistic lock** qua `version` (kể cả ở bên nhận side effect), và unique partial index chống hai session cùng nhắm một target

> **Vì sao lease chứ không phải advisory lock (ADR-05):** advisory lock gắn với session của database nên vỡ khi đi qua pooler ở chế độ transaction; nó cũng vô hình với người vận hành và chỉ được nhả khi kết nối TCP thật sự đóng — với kết nối treo, điều đó có thể mất vài phút. Lease hiển thị được (`claimed_by`), hết hạn theo lịch định trước, và không giữ transaction mở trong lúc gọi Prometheus hay Kubernetes.

> **Đánh đổi phải chấp nhận:** khi worker chết đột ngột, phải chờ hết lease (60 giây) mới có worker khác nhận — advisory lock nhả nhanh hơn. Worker bị GC pause quá lease có thể tỉnh dậy: fence + `expectedVersion` ở bên nhận chặn nó **trước** khi chạm cluster (bất biến I17, I23).

### 7.2 Ba chiến lược — và một tên gọi được sửa

| Chiến lược | Mục đích | Cách routing | Rollback | Auto-rollback? |
| ---------- | -------- | ------------ | -------- | -------------- |
| **Canary Release** | Giảm rủi ro, tăng dần phơi nhiễm | % theo consistent hash (bucket ổn định) — hai nhóm là **mẫu ngẫu nhiên** của cùng quần thể | Đưa % về baseline ngay lập tức | **Có** — chiến lược duy nhất mà so sánh error rate giữa hai nhánh có ý nghĩa nhân quả |
| **Attribute Split** *(v2 gọi là "A/B Testing")* | Định tuyến theo thuộc tính: quốc gia, gói dịch vụ, phiên bản app | Rule `ATTRIBUTE_BASED` / `SEGMENT` | Chuyển toàn bộ về nhánh cũ | **Không** — hai nhóm khác nhau về bản chất, error rate cao hơn ở nhóm VN có thể do mạng ở VN. Chỉ hiển thị metric và cho phép manual rollback (§6.6 ngữ nghĩa attribution) |
| **Blue/Green** | Rollback nhanh nhất, không downtime | Chuyển 100% một lần sau khi kiểm thử xong | Chuyển ngược lại tức thì | **Không** tự động — không có giai đoạn "một phần traffic" để so sánh; có thể bật *post-switch guard*: sau khi chuyển 100%, theo dõi N phút so với cửa sổ trước khi chuyển, vượt ngưỡng ⇒ chuyển ngược |

**Ma trận chiến lược × scope [v4]** — v3 không định nghĩa nên `BLUE_GREEN` cho `FLAG_LEVEL` không rõ nghĩa:

| | `FLAG_LEVEL` | `SERVICE_LEVEL` udp-driven | `SERVICE_LEVEL` tool-driven |
| - | ------------ | -------------------------- | --------------------------- |
| `CANARY` | Ramp `serve.weights` của một rule | Rollout CR `setWeight` + `pause: {}` | Flagger `Canary` / Argo `Rollout` có `analysis` |
| `ATTRIBUTE_SPLIT` | Rule `ATTRIBUTE_BASED`/`SEGMENT` serve variant mới; promote = đổi default variant | Istio `VirtualService` match theo header/cookie | Flagger A/B (`match` headers) |
| `BLUE_GREEN` | Không áp dụng — flag đổi default variant là "chuyển 100%" rồi; dùng `CANARY` với `step_percent = 100` | Rollout CR `blueGreen` strategy | Argo `Rollout` blueGreen |

> **Vì sao đổi tên `AB_TESTING` → `ATTRIBUTE_SPLIT` [vá B15]:** A/B testing đúng nghĩa đòi hỏi thiết kế thực nghiệm — phân nhóm ngẫu nhiên, tính cỡ mẫu, kiểm định ý nghĩa thống kê, kiểm soát peeking. Thiết kế này **chỉ làm phần định tuyến**, không làm phần suy luận thống kê. Gọi đúng tên chức năng vừa trung thực về mặt khoa học, vừa tránh bị phản biện "đâu là p-value của bạn". Phân tích thống kê được ghi ở §17 như hướng mở rộng, cùng với business metrics.

### 7.3 Traffic Routing — ai điều khiển cái gì

```mermaid
flowchart TD
    START["Tạo RolloutSession"]
    SCOPE{"rollout_scope?"}

    FLAG["FLAG_LEVEL — executor: flag-level\nUDP là control loop duy nhất\nFlagger/Argo KHÔNG tham gia"]
    FLAGACT["Service 3 gọi Service 2:\nPATCH serve.weights của rule + If-Match version\nSSE đẩy xuống mọi SDK trong vài trăm ms"]

    SVC{"control_mode?"}
    UDPD["udp-driven\nRollout CR: pause vô hạn mọi step, KHÔNG có analysis\nhoặc Flagger Canary với webhook gate\nService 3 phân tích và gọi promote"]
    TOOLD["tool-driven\nCanary/Rollout CR đầy đủ analysis\nFlagger/Argo tự quyết định\nService 3 CHỈ ĐỌC status để mirror"]

    TC{"traffic.control\nprovider?"}
    ARGO["Argo Rollouts\ntrafficRouting: istio | nginx | traefik | smi"]
    FLGR["Flagger\nprovider: istio | linkerd | nginx | traefik"]

    START --> SCOPE
    SCOPE -->|FLAG_LEVEL| FLAG --> FLAGACT
    SCOPE -->|SERVICE_LEVEL| SVC
    SVC -->|udp-driven| UDPD --> TC
    SVC -->|tool-driven| TOOLD --> TC
    TC -->|argo-rollouts| ARGO
    TC -->|flagger| FLGR
```

**`SERVICE_LEVEL` + `udp-driven` qua Argo Rollouts — Rollout CR không có `analysis`, có `trafficRouting`:**

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata:
  name: my-app
  namespace: udp-myproj-prod
  annotations:
    udp.io/session-id: "8f3a..."
    udp.io/control-mode: "udp-driven"
spec:
  strategy:
    canary:
      # [v4] BẮT BUỘC có trafficRouting. Không có nó, setWeight chỉ xấp xỉ bằng SỐ REPLICA
      # (10% = 1/10 pod), không phải trọng số traffic — sai lệch lớn ở replica thấp.
      canaryService: my-app-canary
      stableService: my-app-stable
      trafficRouting:
        istio:
          virtualService: { name: my-app, routes: [primary] }
      # KHÔNG có khối `analysis:` — nếu có, Argo Rollouts sẽ tự promote/abort
      # và tranh chấp với Service 3. Đây là bất biến của ADR-01, có test kiểm tra (I4).
      steps:
        - setWeight: 10
        - pause: {} # dừng vô hạn, chỉ Service 3 gọi promote mới đi tiếp
        - setWeight: 30
        - pause: {}
        - setWeight: 60
        - pause: {}
```

**Cách Service 3 "gọi promote" — Argo Rollouts không có REST API [v4]:** Service 3 tái hiện đúng patch của `kubectl argo rollouts`:

| Lệnh | Patch lên `Rollout` | Điều kiện trước khi patch |
| ---- | ------------------- | ------------------------- |
| `promote` | `status.pauseConditions = []`, xóa `spec.paused` | Đọc `status.currentStepIndex`; chỉ patch nếu bằng chỉ số bậc mà session đang ở (**observed state = expected**), gửi `metadata.resourceVersion` để API server từ chối nếu CR đã đổi |
| `promote --full` | `status.promoteFull = true` | Chỉ từ intent `PROMOTE` của người dùng |
| `abort` | `status.abort = true` | **Phải `promote` (unpause) trước nếu đang ở `pause: {}`** — abort trên Rollout đang paused từng gây vòng lặp vô hạn (argo-rollouts #3756) |
| `retry` | `status.abort = false` | Sau khi người dùng chọn thử lại |

Vì `promote` không idempotent như "đặt weight = 30" (mỗi lần gọi đi thêm một bậc), kiểm `currentStepIndex` trước khi patch là bắt buộc — crash giữa promote và ghi DB rồi tick sau promote thêm bậc nữa là lỗi thật của v3.

**`SERVICE_LEVEL` + `udp-driven` qua Flagger — dùng webhook gate [v4]:** v3 chỉ cho phép Flagger ở chế độ tool-driven. Thực ra Flagger gate thủ công được: `Canary.spec.analysis.webhooks` với `type: confirm-traffic-increase` và `confirm-promotion` gọi vào Service 3; Service 3 trả 200 khi quyết định là PROMOTE, 403 để giữ bậc. Flagger vẫn là bên ghi routing, Service 3 là bên quyết định — đúng bất biến ADR-01. Cách này cho phép so sánh udp-driven trên **cả hai** tool ở E5.

**`SERVICE_LEVEL` + `tool-driven` — công cụ tự chạy, Service 3 chỉ soi gương:**

```yaml
apiVersion: flagger.app/v1beta1
kind: Canary
metadata:
  name: my-app
  annotations: { udp.io/session-id: "8f3a...", udp.io/control-mode: "tool-driven" }
spec:
  analysis:
    interval: 30s        # [v4] cân bằng với analysis_interval của UDP khi đo E5
    threshold: 2         # = maxConsecutiveBreaches
    maxWeight: 50
    stepWeight: 10
    metrics:
      - name: request-success-rate
        thresholdRange: { min: 99 }
```

Ở chế độ này Service 3 **không gọi bất kỳ API ghi nào** lên CR ngoài `promote`/`abort` do người dùng bấm; nó đọc `status.phase`, `status.canaryWeight` (Flagger) hoặc `status.currentStepIndex`, `status.phase` (Argo) và mirror sang `RolloutSession` để Portal hiển thị nhất quán cho cả hai chế độ.

> **[v4.11, Plan #51, D-P40] Hiện thực SERVICE_LEVEL.** (1) **Ai ghi gì:** Service 1 (`udp-workload`) ghi SPEC của đối tượng giao hàng — `Rollout.spec.strategy` cùng image mới trong MỘT merge patch có điều kiện `resourceVersion`, `AnalysisTemplate` (tool-driven), `Canary` của Flagger rồi image của `Deployment`; Service 3 (`udp-traffic`) chỉ ghi `rollouts/status` (promote = `pauseConditions: null`, promote-full, abort) và route `udp-attribute-split` trong `VirtualService` (ATTRIBUTE_SPLIT udp-driven — Argo chỉ sửa trọng số của route có tên trong `trafficRouting`, nên hai bên không ghi cùng một route). (2) **Tool** là của environment: binding `traffic.control` (bản env thắng bản cluster); ô ma trận §7.2 công cụ không làm được ⇒ 422 kèm lý do (`serviceLevelIssue`, cùng hàm cho Portal): Flagger không BLUE_GREEN, Argo không ATTRIBUTE_SPLIT tool-driven, ATTRIBUTE_SPLIT udp-driven cần Istio. (3) **Chiến lược dựng từ strategy GỐC** (annotation `udp.io/previous-strategy`, ghi một lần) — không từ strategy của session trước; deploy thường (Luồng 3) sau session trả strategy về bản gốc trong cùng lần ghi image, và bị từ chối khi workload đang có session sống. (4) **Soi gương:** trạng thái cũ ngay sau lần ghi của S1 không bao giờ đọc thành "xong" (Argo: `observedGeneration`; Flagger: `lastTransitionTime` sau lúc tạo session); Argo udp-driven chỉ đồng bộ trọng số khi Rollout đứng yên ở một bậc. (5) **Flagger udp-driven:** Canary không có metrics; gate `confirm-traffic-increase`, `confirm-promotion`, `rollback` gọi `POST /webhooks/flagger/:sessionId/:gate` của Service 3 với token HMAC của đúng session; Service 3 trả lời CHỈ ĐỌC `last_decision`, trạng thái và intent — một control loop. Chạy với controller thật: sổ nợ (`service-level-cluster`).

**`FLAG_LEVEL` — không có YAML nào cả:**

```typescript
// Service 3 → Service 2. Không chạm vào Kubernetes.
await flagService.patch(`/internal/rules/${session.targetingRuleId}`, {
  weights: [{ variantId: session.targetVariantId, weight: nextPercent * 1000 },
            { variantId: otherVariantId,          weight: 100_000 - nextPercent * 1000 }],
  reason: `rollout:${session.id} step`,
}, { headers: { "If-Match": `"${session.id}:${session.version}"` } });
// Service 2 [v4.1]: đọc RolloutSession theo sessionId — lease còn hạn, đúng rule, status đang hoạt động,
// và version BẰNG đúng giá trị trong If-Match; khác ⇒ 412 Precondition Failed.
// Thành công ⇒ transaction ADR-05 (khóa env → đổi rule → outbox), NOTIFY, SSE đẩy tới mọi SDK.
// Rollback = đặt weight về baseline_percentage → có hiệu lực gần như tức thì,
// không cần rolling update, không chờ pod khởi động lại.
```

### 7.4 Metrics Analysis — qua `MetricsProvider`, có baseline và kiểm định [vá B10; v4]

v2 viết thẳng `http_requests_total{app, version}` vào Service 3. v3 dùng truy vấn mẫu theo OpenTelemetry semantic conventions nhưng (a) lược đồ nhãn không khớp §6.6, (b) `decide()` chỉ dùng ngưỡng tuyệt đối dù văn bản hứa có baseline, (c) không có kiểm định thống kê nên ở 100 request ngưỡng 1% vô nghĩa. v4 sửa cả ba; lược đồ nhãn thống nhất với §6.6 và §11.

```promql
# --- SERVICE_LEVEL: so sánh theo version ---
# [v4.7] ff="" = CHỈ series tổng: mỗi request còn nằm trong series của từng tracked flag (§6.6)
# Error rate (canary); baseline thay $version bằng version_old
sum(rate(http_server_request_duration_seconds_count{
  service_name="$service", namespace="$ns",
  service_version="$version", ff="", http_response_status_code=~"5.."
}[$window]))
/
sum(rate(http_server_request_duration_seconds_count{
  service_name="$service", namespace="$ns", service_version="$version", ff=""
}[$window]))

# Latency P99
histogram_quantile(0.99, sum by (le) (rate(
  http_server_request_duration_seconds_bucket{
    service_name="$service", namespace="$ns", service_version="$version", ff=""
  }[$window])))

# Request count và error count (tuyệt đối) — cho warm-up, minErrors và z-test
sum(increase(http_server_request_duration_seconds_count{
  service_name="$service", namespace="$ns", service_version="$version", ff=""
}[$window]))

# --- FLAG_LEVEL (C1): so sánh theo nhánh flag, CÙNG một version, nhãn ff="<flagKey>=<variant>" ---
sum(rate(http_server_request_duration_seconds_count{
  service_name="$service", namespace="$ns",
  ff="$flagKey=$variant", http_response_status_code=~"5.."
}[$window]))
/
sum(rate(http_server_request_duration_seconds_count{
  service_name="$service", namespace="$ns", ff="$flagKey=$variant"
}[$window]))
# baseline: ff="$flagKey=$baselineVariant"
```

> **[v4.7] `ff=""` ở mọi truy vấn không nhắm nhánh.** Middleware ghi mỗi request vào series tổng `ff=""` CỘNG mỗi series tracked (§6.6), nên bốn truy vấn phân tích (request count, error count, error rate, p99) khi chưa có matcher `ff` tự thêm `ff=""` — không có nó thì một request đánh giá T tracked flag được đếm 1 + T lần. Truy vấn probe (pha 1 và `ff=~"^<key>=.*"` của pha 2) giữ nguyên: thêm `ff=""` ở đó thì pha 2 luôn rỗng và mọi rollout FLAG_LEVEL hết hạn. `namespace` không do middleware phát mà do Prometheus gắn khi scrape — job `sample-app` của #22 phải gắn nó, và `service_name` phải bằng `workloadName` của rollout.

> **[v4.11] Số lỗi là 0 khi CÓ lưu lượng mà không có series 5xx (Plan #31).** Histogram chỉ sinh series cho bộ nhãn đã quan sát, nên nhánh khoẻ chưa từng trả 5xx không có series lỗi và `sum(...)` trên tập rỗng là vector rỗng — `hasData = false`, `decide()` HOLD mãi đúng canary tốt nhất. Truy vấn lỗi (error count, tử số error rate) viết `(<lỗi> or 0 * <tổng>)`: ra 0 khi series tổng có mặt, vẫn rỗng khi không có lưu lượng nào — I7 không đổi. Nguồn SaaS (§5.4) áp cùng luật ở phía provider.

| Cơ chế | Mô tả |
| ------ | ----- |
| Truy vấn mẫu | Theo OTel semconv (`http.server.request.duration`), nhãn `ff` theo §6.6, khớp với Golden Path template |
| Override | `RolloutSession.metric_queries` cho app dùng tên metric riêng (vd app cũ dùng `http_requests`). **[v4.2]** Hình dạng `{ metricBase }` (`metricQueriesSchema`, tên phải khớp `PROMETHEUS_METRIC_NAME`); các truy vấn ghép từ `<metricBase>_count` / `<metricBase>_bucket` |
| Kiểm tra trước | **[v4.4] Hai pha.** Pha 1 — lúc tạo rollout (S1): WORKLOAD có lưu lượng không; không ⇒ **chặn tạo rollout** (422 `METRICS_NOT_AVAILABLE`) kèm hướng dẫn; probe trả `scrapeIntervalSec` đo trên chính workload để validator ép `metric_window ≥ 4 × scrape`. Pha 2 — S3 trong `start()`, SAU `track`: có lưu lượng mang nhãn `ff` của **flagKey** (không phải variant) không; không ⇒ HOLD, không áp bậc đầu, quá `labelWaitSeconds` ⇒ FAILED/EXPIRED. Bản v4 kiểm `ff` ở pha 1 — trước `track` — nên không bao giờ thấy gì |
| **Ngưỡng tuyệt đối + `minErrors`** [v4] | `errorRate > threshold` **và** `errorCount ≥ minErrors` (mặc định 5). Ở 100 request, 1 lỗi = 1%; không có `minErrors`, ngưỡng 1% rollback vì một request |
| **Ngưỡng tương đối + kiểm định hai tỉ lệ** [v4] | `errorRate(canary) > k × errorRate(baseline)` (mặc định k = 1.5) **và** z-test một phía `z > 1.645` (α = 0.05). Tránh rollback nhầm khi hệ thống vốn có nền lỗi, và tránh coi chênh lệch trong nhiễu là tín hiệu. **Đây không phải sequential testing** (LaunchDarkly/GrowthBook dùng để kiểm soát peeking qua nhiều lần đo) — ghi ở §16 là giới hạn, §17 là hướng mở |
| Cửa sổ và độ trễ | Chỉ đo khi `now ≥ last_step_at + window + scrape_lag`; hai breach chỉ tính "liên tiếp" nếu cách nhau ≥ một cửa sổ (không chồng lấn). **[v4.2]** Khoảng cách tính từ lần vượt **được đếm** gần nhất (`last_decision.breachAt`), không từ lần đo ngay trước: nhịp đo ngắn hơn cửa sổ nên lần đo chồng lấn là chuyện thường — nó không cộng chuỗi (cùng dữ liệu đếm hai lần) và cũng không xoá chuỗi (lỗi vẫn đang đó); chỉ một lần đo sạch mới xoá |
| Ghi vết | Chuỗi truy vấn thật + cửa sổ thời gian được lưu vào `last_decision.metricSnapshot` và vào `RolloutEvent.metric_snapshot` khi chuyển trạng thái |

```typescript
/** Kiểm định hai tỉ lệ (pooled), một phía: H1 = canary có tỉ lệ lỗi cao hơn baseline */
function twoProportionZ(e1: number, n1: number, e2: number, n2: number): number {
  const p1 = e1 / n1, p2 = e2 / n2, p = (e1 + e2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  return se === 0 ? 0 : (p1 - p2) / se;
}
```

### 7.5 Warm-up và chống rollback nhầm

```
Vấn đề 1 — Ít dữ liệu:
    Ngay sau khi bắt đầu (traffic 10%), chỉ vài request đi vào nhánh mới.
    1 request lỗi trên 2 request = error rate 50% → rollback oan.
Giải pháp: chỉ đánh giá sau khi nhánh mới nhận >= warm_up_requests (mặc định 100).

Vấn đề 2 — Spike thoáng qua:
    Một lần GC pause hay một lần restart dependency đẩy p99 vọt lên trong 30 giây.
Giải pháp: chỉ rollback khi vượt ngưỡng ở maxConsecutiveBreaches lần đo LIÊN TIẾP
           (mặc định 2) trên các cửa sổ KHÔNG chồng lấn. Một lần vượt đơn lẻ chỉ tạo HOLD.

Vấn đề 3 — Nguồn metrics chết:
    Prometheus không trả dữ liệu. Nếu quy ước "không dữ liệu = không lỗi"
    thì canary tự promote lên 100% đúng lúc hệ thống đang hỏng nặng nhất.
Giải pháp: hasData = false ⇒ HOLD, không bao giờ ⇒ PROMOTE.
           HOLD kéo dài quá max_duration_seconds ⇒ FAILED (fail_reason = EXPIRED).

Vấn đề 4 — Traffic quá thấp, không bao giờ đủ warm-up:
    Môi trường lab hoặc dịch vụ ít dùng có thể không bao giờ đạt 100 request.
Giải pháp: max_duration_seconds kết thúc rollout thay vì treo mãi (và revert về baseline);
           Portal hiển thị rõ "đang chờ đủ dữ liệu: 34/100" kèm thời gian còn lại.

Vấn đề 5 — Độ phân giải kém ở traffic thấp [v4]:
    100 request, 1 lỗi = 1%. Ngưỡng 1% rollback vì một request.
Giải pháp: minErrors (mặc định 5) — một breach cần cả tỉ lệ lẫn số lỗi tuyệt đối;
           ngưỡng tương đối dùng z-test nên tự tính tới cỡ mẫu.

Vấn đề 6 — Đo lẫn dữ liệu bậc trước [v4]:
    Sau khi PATCH, SDK cập nhật ~1s, Prometheus scrape 15–60s; rate()[30s] ngay sau đó
    nhìn thấy hỗn hợp của 10% và 20%.
Giải pháp: chỉ đo khi now ≥ last_step_at + window + scrape_lag; window ≥ 4 × scrape;
           hai breach chỉ "liên tiếp" nếu cách nhau ≥ một cửa sổ.
```


### 7.6 Manual Override — qua cơ chế intent [vá B3, B5]

Portal **không bao giờ** gọi thẳng Kubernetes. Nó ghi *ý định*; Service 3 thực thi. Đây là điều giữ cho hệ thống chỉ có một bên ghi vào cluster.

| Action | Portal (Service 1) làm gì | Service 3 làm gì ở vòng kế tiếp |
| ------ | ------------------------- | ------------------------------- |
| `PAUSE` | Ghi `RolloutEvent(PAUSE, is_intent=true)` | Đặt `status = PAUSED`, ghi event thực thi. Không đổi traffic |
| `RESUME` | Ghi intent `RESUME` | Đặt `status = IN_PROGRESS`, tiếp tục đánh giá |
| `PROMOTE` | Ghi intent `PROMOTE(100)` | Áp dụng 100% lên cluster (hoặc gọi `argo rollouts promote --full`), rồi `status = DONE` |
| `ROLLBACK` | Ghi intent `ROLLBACK` | Đưa traffic về 0 (SERVICE_LEVEL) hoặc về `baseline_percentage` (FLAG_LEVEL), `status = FAILED`, `fail_reason = MANUAL` |
| **[v4.4] Rollout chưa áp bậc nào** (PENDING, hoặc PAUSED từ PENDING) | Khi PENDING, S1 chỉ nhận `ROLLBACK` (nghĩa "huỷ"); PAUSE/RESUME/PROMOTE ⇒ 409. PAUSED-từ-PENDING (chỉ sinh ra từ hàng cũ, trước luật này) S1 nhận như PAUSED thường — để RESUME đưa nó về PENDING được | ROLLBACK ⇒ đóng FAILED/MANUAL **không PATCH, không DeploymentEvent** (traffic chưa từng đổi — một ROLLBACK giả làm lệch change-failure-rate của DORA); RESUME ⇒ về PENDING (không vào IN_PROGRESS — vượt cổng probe pha 2 và ramp từ traffic hiện hành); PROMOTE ⇒ bỏ qua có lý do (promote mù bằng tay) |

**Khi hành động an toàn phụ thuộc vào service khác [v4]:** rollback FLAG_LEVEL là `PATCH` sang Service 2; nếu Service 2 chết thì v3 không có nhánh xử lý — hành động an toàn phụ thuộc vào availability của service khác. v4: executor retry với backoff trong tối đa `rollbackRetrySeconds` (mặc định 120); hết hạn ⇒ `status = FAILED`, `fail_reason = DEPENDENCY_DOWN`, ghi `RolloutEvent(DEPENDENCY_DOWN)`, phát alert `udp_rollback_blocked_total` (P1). Ngoài ra Service 3 giữ **kill-switch trực tiếp**: với quyền column-level hẹp (`flag_targeting_rules.serve` cùng ba quyền hẹp khác của §1.2 — [v4.3] bốn quyền) và transaction đúng kỷ luật ADR-05 (khóa `Environment` → đổi `serve` → ghi outbox), Service 3 được phép ghi thẳng DB **chỉ trong nhánh DEPENDENCY_DOWN** — outbox + poll của các replica Service 2 còn sống (hoặc khi hồi phục) vẫn lan truyền đúng. Đây là ngoại lệ có chủ đích của quy tắc writer, ghi ở §1.2 và có test **I30** — bao gồm cả chiều ngược lại: khi Service 2 còn sống, `GRANT` mức cột phải chặn S3 sửa bất cứ thứ gì ngoài bốn quyền hẹp đó. **[v4.1] Hai việc kill-switch phải tự làm**, vì nó là writer DUY NHẤT đi vòng qua Service 2 — mà Service 2 làm hai việc này cho mọi đường ghi khác: (1) sắp `weights` theo `variantId` (§6.4 — sai thứ tự là đảo nhóm người dùng, vỡ I1); (2) ghi `change_type = 'rule.ramped'`, không phải một giá trị ngoài từ vựng §2.2. Ngày dựng kill-switch, trigger `trg_rule_serve_variants` phải thêm phép kiểm thứ tự — hôm nay chưa có writer nào đi vòng qua Service 2 nên chưa có gì để chặn. **[v4.3] Đã dựng.** Kill-switch nằm ở `executors/kill-switch.ts` của S3: `fence.assert()`, rồi `writeWithOutbox` (khoá environment → đọc lại rule `FOR UPDATE` → `UPDATE serve` bằng `canonicalizeServe` → đẩy `flag_env_configs.updated_at` → ghi trạng thái session TRONG cùng transaction → hash và outbox `rule.ramped` bằng `stateFor` của `@udp/flag-snapshot`). `updateIfVersion` trả 0 hàng thì cả transaction lùi, kể cả `serve` — đây là chốt fencing phía database thay cho `assertFencing` của S2 mà kill-switch không đi qua. Trigger `trg_rule_serve_variants` kiểm thứ tự `weights` (`variantId` tăng dần nghiêm ngặt, `COLLATE "C"`, mã `UDP04`), SAU phép kiểm orphan và chỉ khi `serve` thật sự đổi. Kill-switch áp được thì session đóng FAILED/DEPENDENCY_DOWN với `current_traffic_percentage` = baseline và một `DeploymentEvent(ROLLBACK)` mang `via: "kill-switch"`; `udp_rollback_blocked_total` vẫn tăng vì S2 chết vẫn là sự cố cần người, và `udp_pd_kill_switch_total{outcome}` cho biết kill-switch có cứu được không. Bước 4 của `writeWithOutbox` là INSERT thô không `RETURNING`: `create` của Prisma cần SELECT trên sổ outbox, thứ `udp_s3` không có (đo 12/09/2026: 42501). Ba chốt QA [v4.3] thêm: (1) executor tách `REJECTED` (S2 trả 4xx khác 412 — sống và từ chối) khỏi `FAILED` (mạng, hết giờ, 5xx): chỉ `FAILED` được thử lại và chỉ nó dẫn tới kill-switch, vì kill-switch dành cho S2 CHẾT, không để đi vòng qua một lời từ chối có lý do — `REJECTED` thì HOLD kèm lý do; (2) kill-switch so tập variant của rule đọc lại dưới khoá với tập vòng reconcile đã đọc — khác ⇒ rule đã bị sửa ngoài rollout, không ghi đè; (3) `updated_at` được đẩy TĂNG NGHIÊM (`GREATEST(updated_at + 1ms, now())`), vì `now()` là giờ bắt đầu transaction và có thể không lớn hơn mốc của lần ghi commit ngay trước.

**Độ trễ và cách xử lý:** intent được xử lý ở vòng quét kế tiếp (≤ 5 giây, `LOOP_INTERVAL_MS`). Service 1 còn phát `NOTIFY rollout_intent` **trong chính transaction ghi intent**, qua kết nối pooled thường của nó — `NOTIFY` đi qua pooler transaction mode được, chỉ `LISTEN` là không (đã đo, ADR-05); Service 3 `LISTEN` bằng role của chính nó (`DATABASE_URL_S3_DIRECT`, cùng khuôn với S2) và đánh thức vòng lặp tức thì. **[v4.3] Đã dựng:** payload `{ sessionId }` (`ROLLOUT_INTENT_CHANNEL` và cặp hàm format/parse ở `@udp/shared-types`), `reconciler.wake(sessionId)` đi qua cùng semaphore với vòng quét, session đang chạy thì chạy lại đúng một lượt; nghe được (lần đầu hoặc sau khi nối lại) thì quét bù một vòng vì notice lúc kênh vắng đã mất. Đo 12/09/2026: notice từ pooler 6543 tới `LISTEN` của `udp_s3` qua 5432 sau ~0,5 giây. Cờ riêng `ROLLOUT_INTENT_LISTEN_ENABLED`, không dùng chung công tắc E4 `CHANGEFEED_NOTIFY_ENABLED`. Kênh polling vẫn giữ nguyên làm phương án dự phòng — nếu notification bị mất, hệ thống vẫn đúng, chỉ chậm hơn.

**Cưỡng chế quyền:** `PROMOTE` và `ROLLBACK` trên environment có `is_production = true` yêu cầu role `OWNER`/`MAINTAINER` (§2.2) và luôn được ghi `AuditLog` kèm `actor_user_id`. **[v4.4]** Theo đúng ma trận §2.2, hiện thực đòi `OWNER`/`MAINTAINER` cho MỌI action ở MỌI environment (và cho khởi tạo rollout). Intent ghi CÓ ĐIỀU KIỆN trong một câu: session còn sống, PENDING chỉ nhận ROLLBACK, và chưa có intent nào chờ — kiểm ngoài câu lệnh thì S3 đóng session giữa hai bước để lại một intent không ai xử lý.

### 7.7 Vòng đời một flag-level rollout — minh họa đóng góp C1

```mermaid
sequenceDiagram
    participant DEV as Developer
    participant S1 as core-backend
    participant S3 as pd-controller
    participant S2 as flag-service
    participant APP as App (SDK + Hook + Middleware)
    participant PROM as Prometheus (trong cluster)

    DEV->>S1: Tạo rollout FLAG_LEVEL<br/>flag=checkout-v2, variant=on, step=10%, analysis=30s, dwell=300s
    S1->>PROM: probe pha 1 [v4.4] qua @udp/metrics-provider — workload "checkout" có lưu lượng không?
    PROM-->>S1: có; scrapeInterval=15s (đo trên series của workload)
    alt Không có lưu lượng
        S1-->>DEV: 422 — app chưa cài udpMetricsMiddleware, kèm hướng dẫn
    else Có lưu lượng
        S1->>S1: RolloutSession PENDING + lease khai sinh (S1 chỉ tạo hàng)
        S1->>S2: POST /internal/rollouts/:id/track — thêm checkout-v2 vào trackedFlags của env
        S2->>APP: SSE flag_changed (kind trackedFlags)
        S1-->>DEV: 201 {sessionId}

        S3->>PROM: probe pha 2 [v4.4] — lưu lượng mang ff=~"checkout-v2=.*"? (chưa thì HOLD, không PATCH)
        S3->>S3: claim lease; PENDING → start(): đọc baseline_percentage = 0 (S1 đã ghi lúc tạo), PATCH weights on=10% (If-Match)
        S3->>S3: status = IN_PROGRESS (S3 là writer duy nhất của status)
        S2->>APP: SSE flag_changed
        Note over APP: 10% người dùng thấy nhánh mới<br/>metric HTTP mang nhãn ff="checkout-v2=on"

        loop Mỗi 30 giây (analysis_interval), độc lập với dwell 300s
            S3->>PROM: errorCount/requestCount cho ff=on VÀ ff=off, cửa sổ 60s, sau last_step_at + 60 + 15
            PROM-->>S3: on: 0.4% (12/3000) so với off: 0.3% (81/27000)
            S3->>S3: Không breach: tuyệt đối OK, tương đối z = 0.9 < 1.645 → last_decision = PROMOTE-OK
            opt Đã ở bậc này ≥ 300s
                S3->>S2: PATCH weights on=20% + If-Match
                S2->>APP: SSE flag_changed
            end
        end

        Note over PROM: Nhánh "on" bắt đầu lỗi
        S3->>PROM: đo lại
        PROM-->>S3: on: 7% (210/3000), off: 0.3%
        S3->>S3: Breach lần 1 (z = 25) → HOLD, last_decision.breachStreak = 1
        S3->>PROM: đo lại sau ≥ 60s (cửa sổ mới, không chồng lấn)
        PROM-->>S3: vẫn 7%
        S3->>S3: Breach lần 2 → ROLLBACK
        S3->>S2: PATCH weights on=baseline (0%) + If-Match
        S2->>APP: SSE flag_changed
        Note over APP: Tính năng tắt cho mọi người<br/>KHÔNG redeploy, KHÔNG restart pod
        S3->>S3: status = FAILED, fail_reason = AUTO_ROLLBACK; RolloutEvent + DeploymentEvent(ROLLBACK)
        S3->>S2: POST /internal/flag-envs/:configId/untrack
        S1-->>DEV: Portal hiển thị lý do, metric snapshot và truy vấn đã dùng
    end
```

> **Điểm mấu chốt để bảo vệ trước hội đồng:** ở kịch bản trên, thời gian từ lúc lỗi xuất hiện tới lúc **phát hiện** (MTTD) bị chi phối bởi scrape interval + cửa sổ + `analysis_interval` + `maxConsecutiveBreaches` — và **các tham số này giống nhau** cho cả ba cơ chế ở E5 (§14), nên MTTD phải tương đương. Khác biệt thật của C1 nằm ở **MTTR**: từ quyết định rollback tới lúc người dùng hết bị ảnh hưởng chỉ mất **một vòng SSE (dưới một giây)** và **không có thao tác deploy nào**; với Flagger/Argo Rollouts, cùng kịch bản đòi hỏi dịch chuyển traffic ở tầng pod và chờ trạng thái ổn định (giây), với redeploy là phút. Đây là con số được đo và so sánh trực tiếp ở §14 E5.

---

## 8. Business Logic — 6 Luồng nghiệp vụ

### 8.1 Luồng 1 — Tạo Project mới (job bền vững) [vá B4 — ADR-02]

```mermaid
sequenceDiagram
    participant FE as FE Portal
    participant BE as udp-core-backend
    participant CM as Credential Module
    participant CV as Capability Validator
    participant JOB as pg-boss worker
    participant CA as Cloud Adapter
    participant DA as Domain Adapter
    participant AUD as Audit + Event Store
    participant Cloud as AWS / GCP / Azure

    Note over FE,BE: GIAI ĐOẠN 1 — CẤU HÌNH (đồng bộ)

    FE->>BE: POST /projects {name, mode, runtime, quota}
    BE->>BE: Project DRAFT + ProjectMember(OWNER)
    BE->>BE: Tạo Environment dev/staging/prod
    BE->>AUD: AuditLog project.create
    BE-->>FE: 201 {projectId, environments}

    FE->>BE: PUT /projects/:id/cloud {provider, mode, credential}
    BE->>CM: Sinh DEK, AES-256-GCM, bọc DEK bằng KEK
    CM->>Cloud: validateCredential (STS / IAM / AAD)
    CM->>Cloud: preflightPermissions — liệt kê quyền còn thiếu
    alt Thiếu quyền
        CM-->>FE: 422 {missingPermissions, docUrl}
    else Đủ quyền
        CM->>BE: Lưu ciphertext + fingerprint, is_active = true
        BE->>AUD: AuditLog credential.create (chỉ fingerprint)
        BE-->>FE: 200 OK
    end

    FE->>BE: PUT /projects/:id/domains {domains[]}
    BE->>CV: validateAndOrder(selected)
    alt Cấu hình không hợp lệ
        CV-->>FE: 422 {code, message, hint, suggestedAction}
    else Hợp lệ
        CV-->>BE: Thứ tự deploy (đồ thị phân bậc)
        BE->>BE: Zod validate từng tool_config, lưu PENDING
        BE-->>FE: 200 OK
    end

    FE->>BE: GET /projects/:id/preview
    BE->>CA: estimateCost()
    BE-->>FE: 200 {domains, deployOrder, estimatedCost, estimatedTime}

    Note over FE,JOB: GIAI ĐOẠN 2 — PROVISIONING (job bền vững)

    FE->>BE: POST /projects/:id/provision (Idempotency-Key)
    BE->>BE: ProvisioningJob state=QUEUED, version=0, payload đầy đủ
    BE->>JOB: boss.send() trong CÙNG transaction qua fromPrisma(tx) — ADR-02
    BE-->>FE: 202 {jobId}

    Note over JOB: Giành việc: claim lease trên ProvisioningJob<br/>UPDATE ... SET claimed_by, claimed_until = now()+5m, version=version+1<br/>WHERE version = $expected. MỌI ghi sau đó đều kiểm version (fencing)
    JOB->>JOB: touch() mỗi 30s — heartbeat CỦA pg-boss, không phải reaper tự viết

    JOB->>JOB: state = NETWORK
    loop Từng ResourceStep có thứ tự (ADR-07)
        JOB->>JOB: 1. lookup(tags + idempotency_key) — đã tồn tại thì dùng lại, KHÔNG tạo mới
        JOB->>JOB: 2. Nếu chưa có: INSERT ProvisionedResource status=CREATING<br/>TRƯỚC khi gọi cloud
        JOB->>CA: 3. create() → VPC / subnet / IGW / NAT / route table / SG
        CA->>Cloud: SDK call (có clientRequestToken nếu API hỗ trợ)
        JOB->>JOB: 4. UPDATE ProvisionedResource provider_id, status=CREATED
        JOB->>CA: 5. waitReady()
    end

    JOB->>JOB: state = CLUSTER (cùng vòng ResourceStep)
    JOB->>CA: IAM role → cluster → OIDC provider → nodegroup → add-on
    CA->>Cloud: Tạo EKS / GKE / AKS, giới hạn publicAccessCidrs về egress của UDP
    Note over CA,Cloud: ADR-06 — bước cuối của Cloud Adapter: tạo namespace udp-system<br/>và BA ServiceAccount có ClusterRole rời nhau (§12.2):<br/>udp-workload, udp-traffic, udp-tooling.<br/>KHÔNG sinh kubeconfig dài hạn
    JOB->>BE: Project.cluster_access = {clusterId, apiEndpoint, caData, controlPlaneSA}

    JOB->>JOB: state = DOMAINS
    loop Theo từng bậc của đồ thị capability (§5.3)
        par Các adapter cùng bậc chạy song song
            JOB->>DA: deploy(ctx, config) — ctx.k8s là ClusterAccess đã xác thực<br/>bằng bound SA token 1h, adapter không tự lấy kubeconfig
            DA-->>JOB: CapabilityBinding[]
        end
        JOB->>JOB: PERSIST binding vào bảng CapabilityBinding<br/>(không giữ trong bộ nhớ worker — worker chết là mất)
        JOB->>JOB: Nạp lại ctx.resolved TỪ BẢNG cho bậc kế tiếp
    end

    JOB->>JOB: state = DONE, Project.status = ACTIVE
    JOB->>AUD: DeploymentEvent DEPLOY_SUCCESS

    Note over JOB,Cloud: NẾU BẤT KỲ BƯỚC NÀO THẤT BẠI
    JOB->>JOB: pg-boss retry theo retryLimit + backoff lũy thừa<br/>(ProvisioningJob.attempt chỉ để hiển thị, KHÔNG dùng làm điều kiện dừng)
    JOB->>JOB: Hết lượt retry ⇒ state = COMPENSATING
    JOB->>CA: delete() từng ResourceStep theo THỨ TỰ NGƯỢC, đọc từ ProvisionedResource
    JOB->>JOB: Mỗi tài nguyên: status CREATED → DELETING → DELETED
    Note right of JOB: Tài nguyên xóa không được (đang bị tham chiếu, API lỗi)<br/>đánh ORPHAN_SUSPECTED để orphan-scan.job và<br/>GET /admin/orphan-resources xử lý, KHÔNG im lặng bỏ qua
    JOB->>JOB: state = FAILED, Project.status = ERROR
    JOB->>AUD: DeploymentEvent DEPLOY_FAILURE + last_error đã redact

    Note over JOB: NẾU WORKER CHẾT GIỮA CHỪNG
    Note over JOB: Không có reaper tự viết (ADR-02 đk 2). Lease hết hạn,<br/>pg-boss giao lại job; worker mới đọc state + ProvisionedResource<br/>và gọi lookup() nên KHÔNG tạo lại tài nguyên đã có.<br/>Worker cũ tỉnh dậy bị chặn bởi fencing: version đã đổi

    FE->>BE: GET /projects/:id/jobs/:jobId/stream (SSE)
    BE-->>FE: {state, currentStep, resources[], progressLog[]}
```

**Năm cơ chế và sự cố thật mà mỗi cơ chế chặn:**

| Sự cố | v2 | v3 | **v4** |
| ----- | -- | -- | ------ |
| Backend restart lúc đang tạo cluster | Job biến mất; project kẹt `PROVISIONING` vĩnh viễn; VPC + cluster đã tạo thành tài nguyên mồ côi **tiếp tục tính tiền** | pg-boss giữ job; reaper tự viết nhận lại sau ≤ 5 phút | pg-boss giữ job; **heartbeat của pg-boss** giao lại. Reaper tự viết bị **bỏ**: hai reaper cạnh tranh có thể tạo hai job pg-boss cho cùng một `ProvisioningJob` |
| Worker mất kết nối DB nhưng **vẫn gọi được cloud** | Không xét | Không xét | **Lease + fencing token**: worker cũ tỉnh dậy thấy `version` đã đổi, mọi UPDATE bị từ chối trước khi kịp gọi cloud lần nữa |
| Cloud API thành công nhưng process chết **trước khi ghi sổ** | Mất dấu tài nguyên | Vẫn mất dấu: v3 ghi sổ **sau** khi gọi | **`ProvisionedResource` ghi TRƯỚC lời gọi** với `idempotency_key UNIQUE`, `status = CREATING`. Resume đọc sổ, `lookup()` theo tag `udp.*` rồi mới quyết định tạo hay dùng lại |
| API cloud không có idempotency token (`CreateVpc`, `CreateSubnet`) | Tạo trùng | Tạo trùng | `lookup(tags)` bắt buộc chạy trước `create()` trong mọi `ResourceStep` |
| Provision fail ở bước 3 | "Cleanup created resources" nhưng không có nơi nào ghi *đã tạo những gì* | Mảng JSONB `created_resources` bị ghi đè khi hai worker cùng chạy | Bảng riêng, mỗi tài nguyên một hàng có trạng thái; compensation chạy `delete()` theo thứ tự ngược và **đánh dấu `ORPHAN_SUSPECTED`** thay vì nuốt lỗi |
| Người dùng bấm provision hai lần | Có thể tạo hai cluster | Unique partial index `idx_one_active_job_per_project` | Thêm header `Idempotency-Key` ở tầng HTTP (§9), nên bấm hai lần trả về **cùng một** `jobId` thay vì 409 |
| Deploy domain sai thứ tự | Thứ tự nằm ngầm trong code orchestrator | Topological sort từ đồ thị capability (§5.3) | Như v3, thêm: binding **persist xuống bảng** sau mỗi bậc, nên bậc sau đọc endpoint thật từ database chứ không từ bộ nhớ worker |

> **Đối soát bắt buộc (ADR-02 đk 4):** `pgboss-reconcile.job` chạy định kỳ so `pgboss.job` với `ProvisioningJob`. Trường hợp thật cần bắt: pg-boss đánh dấu `failed` sau khi hết retry trong khi `ProvisioningJob.state` vẫn là `CLUSTER`, khiến Portal hiển thị "đang tạo cluster" vĩnh viễn. Quy ước: **`ProvisioningJob` là nguồn sự thật nghiệp vụ**, pg-boss chỉ là cơ chế thực thi.

### 8.2 Luồng 2 — Cấu hình Domain (sau khi ACTIVE)

```mermaid
sequenceDiagram
    participant FE as FE Portal
    participant BE as udp-core-backend
    participant CV as Capability Validator
    participant DC as Domain Config Module
    participant JOB as pg-boss worker
    participant DA as Domain Adapter

    FE->>BE: PUT /projects/:id/domains {domains[]}
    BE->>CV: validateAndOrder(cấu hình MỚI, đầy đủ)
    Note over CV: Kiểm tra trạng thái ĐÍCH, không phải phần thay đổi:<br/>tắt Prometheus trong khi Flagger đang bật = MISSING_CAPABILITY
    alt Không hợp lệ
        CV-->>FE: 422 {code, hint, suggestedAction}
    end

    Note over CV: Nhiều provider không-exclusive cho cùng capability<br/>(Prometheus và VictoriaMetrics cùng cho metrics.query)
    alt AMBIGUOUS_PROVIDER
        CV-->>FE: 422 {code, capability, candidates[]}
        FE->>BE: PUT /projects/:id/capability-preferences {capabilityId, providerToolId}
        BE->>DC: Lưu CapabilityPreference — worker restart KHÔNG mất lựa chọn
    end

    BE->>DC: diff(hiện tại, mới) → enable / disable / switch / reconfigure
    BE->>DC: Tính thêm tập CONSUMER cần rebind: adapter đang bật có requires<br/>capability mà provider vừa đổi
    BE->>DC: Zod validate từng tool_config mới
    BE->>DC: Lưu, domain_status = DEPLOYING
    BE->>JOB: enqueue DOMAIN_APPLY
    BE-->>FE: 202 {jobId}

    Note over JOB,DA: JOB — theo bậc của đồ thị; trong cùng bậc,<br/>adapter scope=cluster chạy trước scope=namespace

    Note over JOB,DA: CASE 1 — Bật domain mới (song song trong cùng bậc)
    par
        JOB->>DA: adapter.deploy(ctx, config)
        JOB->>DC: domain_status = ACTIVE, PERSIST CapabilityBinding
    end

    Note over JOB,DA: CASE 3 — Đổi tool (tuần tự, không gián đoạn, CÓ REBIND)
    JOB->>DA: 1. VictoriaMetricsAdapter.deploy(ctx, config)
    JOB->>DA: 2. VictoriaMetricsAdapter.healthcheck(ctx)
    alt healthy = false
        JOB->>DA: VictoriaMetricsAdapter.teardown(ctx, "switch") — hoàn tác
        JOB->>DC: domain_status = ERROR, GIỮ NGUYÊN tool cũ
        Note right of JOB: Prometheus chưa hề bị đụng tới,<br/>consumer vẫn trỏ endpoint cũ đang sống
    else healthy = true
        JOB->>DC: 3. Cập nhật CapabilityBinding của metrics.query sang endpoint mới
        loop 4. REBIND từng consumer theo topo order
            JOB->>DA: FlaggerAdapter.onDependencyChanged(ctx, config, bindingMới)
            Note right of DA: Flagger được cấu hình lại để trỏ<br/>metric server mới. KHÔNG có bước này,<br/>Flagger giữ endpoint đã chết vĩnh viễn
        end
        JOB->>DA: 5. PrometheusAdapter.teardown(ctx, "switch") — CHỈ SAU KHI rebind xong
        JOB->>DC: domain_status = ACTIVE, selected_tool = victoria-metrics
    end

    Note over JOB,DA: CASE 2 — Tắt domain
    JOB->>CV: Còn adapter nào đang cần capability nó cung cấp không?
    alt Còn bên phụ thuộc
        JOB->>DC: Từ chối, domain_status giữ nguyên, báo lỗi lên Portal
    else Không còn
        JOB->>DA: adapter.teardown(ctx)
        JOB->>DC: is_enabled = false, domain_status = PENDING
    end

    Note over JOB,DA: CASE 4 — Đổi cấu hình cùng tool
    JOB->>DA: adapter.configure(ctx, config)
    JOB->>DC: domain_status = ACTIVE

    Note over JOB,DC: Nếu một domain lỗi
    JOB->>DC: domain_status = ERROR cho RIÊNG domain đó
    Note right of JOB: Các domain khác không bị ảnh hưởng<br/>trừ những domain phụ thuộc vào nó — bị đánh dấu BLOCKED
```

**Thứ tự năm bước của CASE 3 — mỗi bước chặn một trạng thái sai cụ thể:**

```
SAI (v2):  Teardown Prometheus → Deploy VictoriaMetrics
           → Có khoảng thời gian KHÔNG có nguồn metrics (gián đoạn)

SAI (v3):  Deploy mới → healthcheck → Teardown cũ
           → Không gián đoạn nguồn metrics, NHƯNG Flagger vẫn được cấu hình
             trỏ vào endpoint của Prometheus vừa bị xóa. Canary analysis đọc
             một địa chỉ đã chết, MetricsProvider trả hasData = false, và theo
             §7.1 điều đó nghĩa là HOLD vĩnh viễn cho tới khi EXPIRED.
             Hỏng âm thầm, đúng loại lỗi khó phát hiện nhất.

ĐÚNG (v4): 1. Deploy VictoriaMetrics
           2. healthcheck OK
           3. Cập nhật CapabilityBinding sang endpoint mới
           4. onDependencyChanged() cho TỪNG consumer theo topo order
           5. Teardown Prometheus
           → Không thời điểm nào mất nguồn metrics
           → Không consumer nào giữ endpoint chết
           → "Blue/Green ở tầng Domain Adapter"

Nhánh hỏng: healthcheck thất bại ⇒ teardown chính cái vừa deploy, giữ nguyên
            tool cũ, KHÔNG chạy bước 3 và 4. Consumer chưa hề bị đụng tới.
```

**CASE 5 — Đổi `CapabilityPreference` mà không đổi tool nào [NEW v4]:** người dùng đang bật cả Prometheus lẫn VictoriaMetrics, và chuyển lựa chọn nguồn cho canary analysis từ cái này sang cái kia. Không có adapter nào được deploy hay teardown, nhưng tập consumer vẫn phải rebind. Luồng rút gọn còn bước 3 và 4. v3 không có case này vì v3 không có chỗ lưu lựa chọn.

> **Vì sao rebind phải đứng trước teardown chứ không phải sau:** nếu teardown trước, tồn tại một cửa sổ trong đó consumer trỏ vào endpoint đã chết. Cửa sổ đó dài bằng thời gian chạy `onDependencyChanged()` của mọi consumer, và nếu một consumer rebind thất bại thì cửa sổ là vĩnh viễn. Đảo thứ tự lại thì trạng thái xấu nhất chỉ là "hai provider cùng tồn tại một lúc", tốn tiền chứ không sai.

### 8.3 Luồng 3 — Deploy (CI/CD Webhook)

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant CI as GitHub / GitLab / Jenkins
    participant BE as udp-core-backend
    participant VER as webhook.verifier
    participant ADP as CI/CD Adapter
    participant ES as Event Store
    participant K8S as K8s Cluster

    Dev->>CI: git push lên nhánh main
    CI->>CI: checkout → test → build image → push registry

    CI->>BE: POST /webhooks/cicd/:projectId/:provider
    BE->>VER: verify(providerId, headers, rawBody)
    VER->>ADP: adapter.verifySignature(...)
    Note over ADP: GitHub: HMAC X-Hub-Signature-256<br/>GitLab: X-Gitlab-Token so sánh hằng thời gian<br/>Jenkins: chữ ký riêng
    alt Chữ ký sai
        VER-->>CI: 401 Unauthorized
        BE->>ES: Ghi nhận lần verify thất bại (phát hiện dò quét)
    else Chữ ký đúng
        BE->>ADP: adapter.parsePayload(rawBody) → {env, status, imageRef, commitSha, commitTimestamp, workloadName, pipelineId}
        BE->>ES: Đã xử lý pipelineId này chưa?
        alt Đã xử lý
            BE-->>CI: 200 OK — bỏ qua trùng lặp
        else Chưa
            BE->>BE: Sinh deployment_id — gom START/SUCCESS/FAILURE của MỘT lần deploy
            alt Pipeline thành công
                BE->>ES: DEPLOY_START {deployment_id, commit_sha, commit_timestamp, workload_name}
                Note over BE,K8S: ADR-06 — S1 lấy bound SA token 1h qua ClusterAccess.<br/>Không đọc kubeconfig từ đĩa, không lưu token xuống DB (I24)
                BE->>K8S: Patch image của workload ĐÃ CÓ (Deployment hoặc Rollout)<br/>trong namespace của ĐÚNG environment
                Note right of BE: ADR-01 — S1 CHỈ ghi image tag, replicas, env var.<br/>KHÔNG bao giờ sửa spec.strategy hay trạng thái rollout;<br/>đó là vùng của Service 3 (I25)
                BE->>K8S: Theo dõi rollout status (có timeout)
                alt Rollout timeout hoặc CrashLoopBackOff
                    BE->>K8S: rollout undo
                    BE->>ES: DEPLOY_FAILURE {deployment_id} + lý do
                    BE->>ES: ROLLBACK {restores_deployment_id = deployment_id, triggered_by = AUTO}
                else Thành công
                    BE->>ES: DEPLOY_SUCCESS {deployment_id}
                    Note right of BE: Version mới ĐANG CHẠY<br/>Feature flag vẫn TẮT<br/>deploy ≠ release
                end
            else Pipeline thất bại
                BE->>ES: DEPLOY_FAILURE {deployment_id}
                Note right of BE: Version cũ vẫn chạy bình thường
            end
            BE-->>CI: 200 OK
        end
    end
```

**Ba điểm sửa so với v2:**

| Vấn đề v2 | Sửa ở v3 |
| --------- | -------- |
| Hardcode `X-Hub-Signature-256` — chỉ đúng với GitHub; GitLab dùng `X-Gitlab-Token`, Jenkins khác nữa | Việc verify thuộc về **CI/CD adapter**: `verifySignature()` + `parsePayload()` nằm trong `DomainAdapter` của từng tool. Thêm CI mới không phải sửa Webhook module — nhất quán với nguyên tắc pluggable |
| Không nói webhook secret được sinh và xoay vòng thế nào | Secret sinh khi bật domain CI/CD, lưu **đã mã hóa** cùng cơ chế §4.3, hiển thị một lần, có nút xoay vòng ghi `AuditLog` |
| Deploy xong không xử lý trường hợp pod không lên được | Theo dõi rollout có timeout; `CrashLoopBackOff` hoặc quá hạn ⇒ `rollout undo` tự động + ghi `DEPLOY_FAILURE` |

> Webhook luôn mang `environment`; deploy vào `prod` yêu cầu environment đó được đánh dấu cho phép deploy tự động, nếu không thì chỉ tạo bản ghi chờ và cần người có quyền bấm duyệt trên Portal.

> **[v4.11, Plan #36, D-P27] Hiện thực.** (1) **Đường dẫn mang project** — `POST /api/v1/webhooks/cicd/:projectId/:provider`: secret được tra TRƯỚC khi đọc thân, nên không parse dữ liệu chưa xác thực; "project không có", "chưa bật CI/CD", "chưa sinh secret" và "chữ ký sai" là CÙNG một 401 (không thành oracle dò project), chữ ký sai ghi `AuditLog` `cicd.webhook.rejected` (không ghi thân hay header). Thân thô tối đa 1 MiB (413), không qua parser JSON toàn cục, không qua CSRF. (2) **Thân là JSON của UDP** `{environment, status, commitSha, commitTimestamp?, imageRef?, workloadName, pipelineId, repo, ref, actor}` — `.strict()`, do bước cuối của pipeline mà `renderPipelineTemplate` sinh dựng rồi ký ĐÚNG chuỗi byte gửi đi; kiểu header là của nhà cung cấp (GitHub `X-Hub-Signature-256: sha256=`, GitLab `X-Gitlab-Token`, CircleCI `circleci-signature: v1=`, Jenkins/Tekton/Drone `X-UDP-Signature: sha256=`), so bằng `timingSafeEqual` sau khi kiểm độ dài. (3) **Secret** 32 byte ngẫu nhiên, niêm phong envelope (AAD `cicd:webhook | project`) ở cột `domain_configs.webhook_secret` của hàng CICD; sinh/xoay bằng `POST /projects/:id/domains/CICD/webhook-secret` (MAINTAINER, audit), giá trị rõ chỉ ở response đó. (4) **Chống trùng** theo `(environment, pipelineId)` dưới advisory lock của transaction — template dùng id đổi theo lượt chạy lại (`run_id-run_attempt`, `CI_PIPELINE_ID-CI_JOB_ID`). (5) **Áp image** bằng `udp-workload`: merge patch mang NGUYÊN mảng `containers` đã đọc (merge patch thay cả mảng) chỉ đổi `image` của container cùng tên workload, thêm `imagePullSecrets: [udp-registry-pull]`, kèm `metadata.resourceVersion` (409 ⇒ đọc lại, thử lại). Workload hay container chưa có ⇒ `DEPLOY_FAILURE`, không tạo mới. **[v4.11, Plan #48, D-P36]** Patch gắn thêm nhãn pod `app.kubernetes.io/version` = tag của image (digest ⇒ 12 chữ số hex đầu; không thành nhãn hợp lệ ⇒ không đụng nhãn): manifest Golden Path đọc nhãn đó qua Downward API vào `service.version`, nên metric luôn mang phiên bản ĐANG chạy — kể cả sau rollback, thứ canary SERVICE_LEVEL cần để phân biệt hai phiên bản. (6) **Theo dõi** ở hàng đợi riêng `udp-deploy` (id job = `deploymentId`), không phải `ProvisioningJob`: hạn là `progressDeadlineSeconds` của chính workload (trần 30 phút), hỏng đọc từ `Progressing=False/ProgressDeadlineExceeded` (Deployment) hay `phase=Degraded` (Rollout) — không cần quyền đọc pod. Quá hạn ⇒ patch về image trước (từ cluster, hay từ lần SUCCESS gần nhất khi lượt thử lại đã áp) rồi FAILURE + ROLLBACK trong CÙNG transaction. Unique index một phần `(deployment_id, environment_id, event_type)` cho bốn loại sự kiện deploy + `ON CONFLICT DO NOTHING` ⇒ hai worker không ghi hai lần SUCCESS; `DEPLOY_START` chưa kết luận là outbox mà đối soát gửi lại. (7) **Duyệt** `POST /projects/:id/deployments/:deploymentId/approve` (MAINTAINER) ghi `DEPLOY_START` từ bản ghi chờ rồi gửi job; bấm đồng thời ⇒ một START, người sau nhận `duplicate`.

> **[v4.12, Plan #61, D-P54] Đóng gói, deploy theo digest, rebase.** (1) Pipeline của sáu CI tự build image: có
> `<context>/<dockerfile>` ⇒ BuildKit (`docker buildx` trên máy có Docker; BuildKit không root trong cluster), không có ⇒
> Buildpacks Paketo (`pack` / `creator`) — quyết định LÚC CHẠY trên đúng commit; đăng nhập registry bằng JWT OIDC của CI
> đổi lấy mật khẩu ngắn hạn (registry của cloud) hay secret của CI (registry khác). (2) Thân webhook mang
> `imageRef = <repo>:<commit>@sha256:<digest>`; Service 1 áp đúng chuỗi đó — byte đã build là byte chạy; nhãn phiên bản
> lấy tag (commit). (3) **Rebase theo lịch** (`kind: "rebase"`): lượt hằng ngày thay lớp hệ điều hành của image Buildpacks
> của commit đầu `main` rồi báo UDP; Service 1 QUYẾT: lần deploy mới nhất của workload ở production đã thành công với
> cùng `repo:commit` mà digest khác ⇒ deploy như webhook thường (tự deploy hay chờ duyệt); đúng image ⇒ `unchanged`;
> chưa xong / commit khác / chưa deploy ⇒ `skipped` + lý do — hai trạng thái này không ghi sự kiện, và rebase không bao
> giờ đè một lần rollback có chủ đích. Lượt rebase chỉ nhận cho environment production; rebase hỏng thì CI đỏ, không báo
> (không phải một lần deploy hỏng, không vào tỉ lệ lỗi thay đổi). Danh sách deployment có cờ `rebase`.

> **[v4.12, Plan #61 61d-1, D-P54] Cổng deploy: ràng buộc repository và chữ ký image.** (1) **Mọi project:** webhook báo
> thành công phải mang image thuộc `<registryRef>/<slug>` (đúng `%IMAGE%` của pipeline) — không thì 422 và nhật ký
> `cicd.webhook.foreign-image`; trước đây lộ secret webhook là deploy được image bất kỳ. (2) **Ký:** pipeline ký image
> SAU bước quét bằng khoá KMS ở cloud của CHÍNH project (cosign 3.1.3; bundle Sigstore và chữ ký tương thích simple
> signing cho podman/CRI-O; annotation được ký: project, commit, nhánh, lượt chạy, giờ ký), gửi bundle trong thân
> (`signature`). Service 1 kiểm bằng khoá CÔNG KHAI đã lưu (`@sigstore/verify`, không Rekor, không gọi KMS, không đọc
> registry): digest của image, project, commit, nhánh của environment, ký trong 24 giờ và không cũ hơn bản đang chạy —
> bundle lộ ra ngoài không dùng lại được để quay về bản cũ. (3) Sai ⇒ `DEPLOY_FAILURE` mang mã lý do và 422 (bước báo
> của CI đỏ); thiếu chữ ký khi bắt buộc ⇒ `SIGNATURE_MISSING`. Chế độ bắt buộc tự bật ở chữ ký hợp lệ đầu tiên, dưới
> khoá dòng project trong cùng transaction; bật/tắt tay là thao tác riêng có nhật ký (`PUT
> /projects/:id/build/signing-enforce`). Danh sách deployment mang phán quyết của cổng (`signature`).


> **[v4.12, Plan #61 61d-2a, QĐ-17] Trusted Deploy — lời báo mang token OIDC của chính lượt chạy (AC-11).**
> Lớp thứ ba trên cùng một webhook, và nó chứng minh một thứ KHÁC hai lớp kia: HMAC chứng minh **thân**
> không bị sửa, chữ ký image chứng minh **byte** được deploy, Trusted Deploy chứng minh **lượt chạy** là
> thật. Cần nó vì `UDP_WEBHOOK_SECRET` rất hay được đặt làm org-level secret, nên một repo khác trong cùng
> tổ chức đọc được nó — lúc đó claim của token là cổng cuối cùng.
>
> **Bảng nhà cung cấp.** Mọi giá trị dưới đây đã xác minh ngày 02/10/2026 tại tài liệu và tại chính OIDC
> discovery document, không lấy từ trí nhớ. Đây là bản chép thứ hai; bản thứ nhất là
> `TRUSTED_DEPLOY_PROVIDERS` trong `cicd/trusted-deploy.ts`, và
> `packages/design-lint/tests/trusted-deploy-providers.test.ts` khẳng định hai bên bằng nhau — một lỗi
> chính tả trong chuỗi issuer khi đó thành một test đỏ, chứ không thành "từ chối mọi thứ" bí ẩn ở
> production.
>
> | provider | issuer | jwksPath | alg | tokenIdClaim | repoClaim | refClaim | audience |
> | --- | --- | --- | --- | --- | --- | --- | --- |
> | `github-actions` | `https://token.actions.githubusercontent.com` | `/.well-known/jwks` | `RS256` | `jti` | `repository` | `ref` | `webhook-url` |
> | `gitlab-ci` | `config:gitlabUrl` | `/oauth/discovery/keys` | `RS256` | `jti` | `project_path` | `ref` | `webhook-url` |
> | `circleci` | `https://oidc.circleci.com/org/{organizationId}` | `discovery` | `RS256` | `oidc.circleci.com/job-id` | `oidc.circleci.com/project-id` | `oidc.circleci.com/vcs-ref` | `config:organizationId` |
>
> **Bốn luật khai sinh, mỗi luật chặn một đường tấn công cụ thể.** (1) **Issuer suy từ CẤU HÌNH, không bao
> giờ từ `iss` của token** — lấy discovery theo `iss` của một token chưa xác minh là bypass toàn phần, không
> chỉ SSRF: kẻ có secret HMAC dựng issuer của mình, trả JWKS của mình, ký token với mọi claim nó muốn, và
> chữ ký sẽ ĐÚNG. (2) **Mọi lời gọi mạng đi `createEgressFetch`** (§12.1 T11): `gitlabUrl` là cấu hình
> MAINTAINER lưu được và regex của nó nhận cả một địa chỉ nội bộ. Vì vậy KHÔNG dùng `createRemoteJWKSet`
> của `jose` (nó đi `fetch` toàn cục); tự lấy JWKS rồi `createLocalJWKSet`, và đổi lại còn giữ được bản
> khoá cũ khi nhà cung cấp hỏng. (3) **`aud` dựng CHỈ từ cấu hình máy chủ** — `TRUST_PROXY_HOPS` mặc định 0
> nên `req.hostname` LÀ header `Host` do bên gọi đặt, dựng `aud` mong đợi từ đó biến phép kiểm thành "chuỗi
> của kẻ tấn công bằng chính nó"; `projectId` hạ về chữ thường vì regex UUID của webhook là
> case-insensitive. (4) **Xác minh chạy NGOÀI transaction và SAU `verified()`** — ngoài transaction vì nó
> gọi mạng và transaction đang giữ một advisory lock cùng một dòng project đã khoá; sau `verified()` vì mục
> (1) ở trên quy định bốn tình huống trước đó là CÙNG một 401.
>
> **Dùng một lần, và retry khác replay (I41).** Bảng `WebhookTokenUse` giữ `(issuer, token_id)` unique;
> `body_digest` là thứ phân biệt hai ca: gửi lại với thân GIỐNG HỆT từng byte là retry của CI (phản hồi mất
> trên đường về sau khi server đã commit) ⇒ trả lại kết quả cũ; thân KHÁC ⇒ replay ⇒ từ chối. So theo
> `pipeline_id` là không đủ vì phép chống trùng sẵn có tính cả `environment_id`. Ghi bằng
> `ON CONFLICT DO NOTHING` chứ không bắt lỗi trùng khoá (`23505` abort cả transaction nên sau nó không đọc
> được hàng cũ). Token bị tiêu **đúng khi** một `DeploymentEvent` được commit.
>
> **Chế độ bắt buộc** `domain_configs.oidc_required`: tự bật ở token hợp lệ đầu tiên (cùng transaction,
> nhật ký SYSTEM đúng một lần), bật/tắt tay là `PUT /projects/:id/domains/CICD/oidc-required` (MAINTAINER,
> không cho bật khi UDP chưa kiểm được token của CI đang bật), và một **trigger** đưa nó về `false` khi
> `selected_tool` đổi. Luật còn lại, mirror cổng chữ ký: **token CÓ mà không xác minh được ⇒ LUÔN từ chối,
> bất kể chế độ**; thiếu token ⇒ chỉ từ chối khi chế độ đã bật. Lỗi hạ tầng (không lấy được khoá công khai)
> ⇒ **503** để bước báo tự thử lại; lỗi token hay claim ⇒ **401** terminal, và tuyệt đối KHÔNG rơi về HMAC.
> Mỗi lần từ chối ghi `AuditLog` `cicd.webhook.rejected` ở một câu riêng; token không bao giờ vào audit,
> log hay `metadata` (I24).

> **[v4.12, Plan #61 61d-2b-1, QĐ-17] Trusted Deploy cho ba CI chạy TRONG CỤM — khoá kiểm đọc từ chính
> cụm của project (AC-11, I42).** Jenkins, Tekton và Drone không có nhà cung cấp OIDC nào ở ngoài: token
> của chúng là **bound ServiceAccount token** do API server của cụm phát. Bước báo xin token bằng
> `TokenRequest` ngay trong chính nó, với `aud` = đúng địa chỉ webhook tuyệt đối; Service 1 kiểm bằng khoá
> công khai lấy tại `/openid/v1/jwks` **trên kết nối API server của cụm của project đó**.
>
> | tool | chủ thể BẮT BUỘC | nguồn `aud` | KHÔNG chứng minh được |
> | --- | --- | --- | --- |
> | `jenkins` | `system:serviceaccount:udp-build:udp-builder` | `webhook-url` | `nhánh` |
> | `tekton` | `system:serviceaccount:udp-build:udp-builder` | `webhook-url` | `nhánh` |
> | `drone` | `system:serviceaccount:udp-build:udp-builder` | `webhook-url` | `nhánh` |
>
> Bảng trên là bản chép thứ hai; bản thứ nhất là `IN_CLUSTER_TRUSTED_DEPLOY` và `IN_CLUSTER_CI` trong mã, và
> `design-lint/tests/trusted-deploy-providers.test.ts` khẳng định hai bên bằng nhau.
>
> **Vì sao đọc khoá chứ không gọi TokenReview, và vì sao việc đó KHÔNG cần quyền mới.** ClusterRole
> `system:service-account-issuer-discovery` của Kubernetes cho `get` trên `/.well-known/openid-configuration`
> và `/openid/v1/jwks`, và ClusterRoleBinding **mặc định** của nó buộc vào nhóm `system:serviceaccounts` —
> mọi ServiceAccount trong cụm, kể cả `udp-system/udp-tooling` (đọc tại `bootstrappolicy/policy.go` của
> Kubernetes, 03/10/2026). Nên lối này **không** thêm một verb nào vào §12.2, **không** phải bootstrap lại
> cụm đang chạy, và `cluster/bootstrap.ts` không đổi một dòng. Lối TokenReview đòi cả ba: verb
> `authentication.k8s.io/tokenreviews: create` mà không SA nào của §12.2 có, một lượt bootstrap lại mọi cụm,
> và `ClusterAccess.write()` phải đổi kiểu trả về để đọc được `status` — một lần phá vỡ interface hạng nhất
> (ADR-06). Khoá lấy tại `/openid/v1/jwks` chứ **không** theo `jwks_uri` của discovery document: như vậy
> phép kiểm không phụ thuộc một địa chỉ ngoài có với tới được hay không, bất kể `jwks_uri` trỏ đâu, và một
> cụm riêng tư vẫn kiểm được. Chuỗi `issuer` thì vẫn đọc từ discovery, vì đó là chuỗi token mang trong `iss`.
>
> **Hai nửa buộc token vào project, và cần CẢ HAI.** (1) `aud` chặn dùng chéo project — nhưng `aud` do pod
> tự khai, nên một pod trong cụm của project X **xin được** token mang `aud` của project Y. (2) Khoá kiểm
> lấy từ cụm của ĐÚNG project đang nhận webhook (mỗi project một cụm; tên cụm tất định theo `projectId`),
> nên token của cụm X không qua được phép kiểm ở project Y. **Chủ thể không làm được việc này:** mọi cụm
> đều có cùng `system:serviceaccount:udp-build:udp-builder` — đó cũng là lý do pool Workload Identity của
> GCP tách theo project.
>
> **Chủ thể vẫn phải kiểm, vì một lý do khác.** Thiếu phép kiểm đó thì **mọi pod trong cụm** — kể cả chính
> ứng dụng đang được deploy — xin được token với `aud` của webhook rồi tự deploy image bất kỳ. `jose`
> **không** kiểm `sub` (đã đo), nên phép kiểm này nằm ở mã của UDP, và hàng audit của lần từ chối ghi **chủ
> thể nhận được** (một claim, không phải token — I24 vẫn nguyên) vì không có nó thì một lượt Tekton chạy
> thiếu cờ `--serviceaccount` là một lần 401 không ai truy được.
>
> **Thuật toán đọc TỪ CỤM, không ghim cứng.** `id_token_signing_alg_values_supported` của Kubernetes suy từ
> **khoá đang hoạt động** nên có thể là `RS256` hay `ES256`/`ES384`/`ES512`; ghim `RS256` như ba CI SaaS sẽ
> chặn một cụm dùng khoá EC (đo 03/10/2026: `jose` trả `ERR_JOSE_ALG_NOT_ALLOWED`). Lấy danh sách của cụm
> rồi **giao với allowlist** `RS256, ES256, ES384, ES512`; giao rỗng ⇒ **503**, không bao giờ rơi về HMAC.
> `HS*` và `none` không bao giờ có trong danh sách của Kubernetes, nên alg-confusion đóng ở hai lớp.
>
> **Một BẬC yếu hơn ba CI SaaS, và phải đọc đúng như vậy.** Token ServiceAccount **không có** claim repo hay
> ref, và quyền tạo pod trong `udp-build` đến từ RBAC của chart CI chứ không từ UDP, còn nội dung pipeline là
> **tệp trong repo của khách**. Nên lớp này chứng minh "lời báo đến từ một pod build trong namespace
> `udp-build` của đúng cụm của project này" — **không** chứng minh commit, **không** chứng minh nhánh. Hệ quả
> phải công bố: với ba CI trong cụm, kẻ kiểm soát repo vượt được **cả** cổng chữ ký của 61d-1, vì khoá KMS
> cũng chỉ ràng theo chủ thể đó. Luật nhánh vẫn do tệp pipeline giữ, và Portal nói đúng câu đó.
>
> **Cache: hai bộ, và một cache ÂM.** Khoá của cụm cache theo `projectId` (mỗi project một cụm), **không**
> phục vụ bản cũ (`staleMs = 0`): lý lẽ "nhà cung cấp sập thì vẫn deploy được" là lý lẽ của SaaS, còn cụm
> không với tới được thì job deploy cũng không áp được gì — giữ khoá cũ chỉ mở một cửa sổ cho khoá đã xoay.
> Và lần thử HỎNG cũng được ghi mốc (cache âm) để `cooldownMs` có hiệu lực khi chưa có bản khoá nào: mỗi lượt
> đọc cụm kéo theo một lần lấy credential cloud + một token quản trị + hai lời gọi API server, nên không có
> nó thì một kẻ có secret HMAC của một project đang hỏng cụm biến webhook thành máy bơm vào cloud của khách.
>
> **Không thêm mã từ chối nào.** Không lấy được khoá (chưa có cụm, cụm không với tới, tiến trình không có
> đường ra cụm) ⇒ `TOKEN_KEYS_UNAVAILABLE` ⇒ 503 retryable; `sub` sai ⇒ `TOKEN_CLAIM_MISMATCH`; `iss` khác
> chuỗi cụm khai ⇒ `TOKEN_ISSUER_UNEXPECTED`. Tính một-lần vẫn do `webhook_token_uses` cưỡng chế (I41) với
> `token_id` = `jti` — token của `TokenRequest` có `jti` ổn định từ Kubernetes 1.32 (KEP-4193), và **mỗi lời
> gọi `TokenRequest` cấp một token mới** nên hai lượt build không chia nhau một `jti`. Đó cũng là lý do
> **không** dùng projected ServiceAccount token volume: token của nó do kubelet cấp và dùng lại suốt vòng đời.
> Công tắc `oidc_required` dùng chung đường của 61d-2a; `CLUSTER_NOT_READY` là lý do "chưa khả dụng" khi
> project chưa có cụm READY trong sổ tài nguyên.

> **[v4.12, Plan #61 61d-3b] Lớp THỨ TƯ: admission kiểm chữ ký lúc tạo pod (AC-12) — và nó KHÔNG thay cổng
> deploy.** Ba lớp trên nằm trên đường webhook của Service 1, tức chúng chỉ chặn được **đường deploy của UDP**.
> Lớp thứ tư là một `ImageValidatingPolicy` của Kyverno trong cụm của project (§5.5): nó chặn trên đường của
> **API server**, nên nó phủ cả một `kubectl apply` bằng credential bị lộ hay một `kubectl debug` — thứ mà
> không lớp nào ở trên thấy.
>
> Bốn khác biệt phải đọc đúng, vì ba cái trong số đó là chỗ admission **yếu hơn** cổng deploy:
>
> | | cổng deploy 61d-1 | admission 61d-3b |
> | --- | --- | --- |
> | image không thuộc repository của project | **từ chối** (QĐ-16) | **cho qua** — không khớp glob thì Kyverno loại nó khỏi `images.*` |
> | nhánh của environment | kiểm | không kiểm |
> | độ mới / chống phát lại | kiểm (`issued-at` so lần deploy SUCCESS gần nhất) | không kiểm |
> | đường đi vòng qua Service 1 | không thấy | **chặn được** |
>
> Nên hai lớp **bù nhau**, và câu "có Kyverno rồi thì cổng deploy nhẹ đi" là sai. Ô "cho qua" ở hàng đầu là một
> quyết định thiết kế chứ không phải một thiếu sót bị bỏ quên: muốn admission từ chối cả image lạ thì cần một
> policy **thứ hai** dạng catch-all, mà một policy như vậy sẽ đòi chữ ký ở image nền của chính nền tảng (istio,
> Flagger, exporter) — tức chặn cụm. Việc đó cần một danh sách image nền được bảo trì, và nó không thuộc đợt này.
>
> **Đợt này chạy ở `Audit`, không `Deny`.** Lý do: nếu Kyverno từ chối chữ ký của UDP vì một nguyên nhân **thứ
> tám** mà ba vòng QA và phép đo `kyverno-crd` chưa tìm ra, `Deny` sẽ chặn **mọi pod của mọi project** — đúng
> "điểm chết" mà AC-12 cấm. Ở `Audit` thì chế độ hỏng xấu nhất là một báo cáo sai, và nó **quan sát được**: một
> project đã bật ký mà `PolicyReport` toàn vi phạm chính là tín hiệu cho biết còn một nguyên nhân chưa biết. Tín
> hiệu đó đọc bằng `kubectl get policyreport -A`, **không** hiện trên Portal: `udp-tooling` không có quyền nào trên
> `wgpolicyk8s.io` và cấp thêm thì lại là một lượt bootstrap lại mọi cụm — cùng lý lẽ với nhóm `policies.kyverno.io`
> ở trên.
> `Deny` nằm sau việc đưa `validationActions` thành cấu hình của project (§16) — phép đo hành vi lúc chạy (`kyverno-admission-real`) đã đạt ngày 06/12/2026 trên Kyverno 1.19.2. Trong lúc đó **bảo đảm của hệ thống không giảm
> một chút nào** so với trước đợt này: cổng deploy của 61d-1 vẫn từ chối image chưa ký khi `enforce` bật.


**Vì sao `deployment_id` là bắt buộc chứ không phải trang trí [v4]:** cả năm chỉ số DORA đều tính từ `DeploymentEvent`, và bốn trong năm cần biết **những sự kiện nào thuộc cùng một lần deploy**:

| Chỉ số DORA | Cột cần có | Thiếu thì sao |
| ----------- | ---------- | ------------- |
| Deployment Frequency | `deployment_id` DISTINCT theo `environment_id` + `occurred_at` | Đếm cả START lẫn SUCCESS thành hai lần deploy, con số gấp đôi |
| Lead Time for Changes | `commit_timestamp` và `occurred_at` của SUCCESS | Không có `commit_timestamp` thì không tính được, và nó **không** suy ra được từ `commit_sha` nếu không gọi lại API của Git provider |
| Change Failure Rate | `deployment_id` + có tồn tại `DEPLOY_FAILURE` hoặc `ROLLBACK` trỏ về nó | Không gom được nhóm thì mẫu số sai |
| MTTR (thời gian khôi phục) | `restores_deployment_id` nối lần rollback với lần deploy hỏng | Không biết rollback nào sửa deploy nào, chỉ đo được thời gian giữa hai sự kiện bất kỳ |
| MTTR cho auto-rollback của C1 | `rollout_session_id` | Không phân biệt được rollback do người bấm với rollback do reconciler quyết định, tức là **E5 không đo được** |

Đây là lý do §2.2 thêm năm cột này vào `DeploymentEvent`, và là điều kiện để **E10** (§14.1) tính được DORA từ chính dữ liệu vận hành của UDP mà không cần người dùng bên ngoài.

### 8.4 Luồng 4 — Feature Flag Management

```mermaid
sequenceDiagram
    participant FE as FE Portal
    participant BE as udp-core-backend
    participant FS as udp-feature-flag-service
    participant DB as PostgreSQL
    participant AUD as AuditLog
    participant APP as App SDK

    FE->>BE: POST /projects/:id/flags {key, flagType, variants[], defaultVariantKey, description?}
    BE->>BE: requireProjectRole(DEVELOPER trở lên)
    BE->>FS: POST /internal/flags + X-Udp-Actor-Id, X-Udp-Client-Ip, X-Udp-User-Agent [v4.5]
    FS->>DB: INSERT FeatureFlag (DRAFT) + FlagVariant[]<br/>+ FlagEnvConfig cho MỌI environment (is_enabled = false)
    FS->>AUD: flag.create — [v4.5] TRONG transaction của S2 (I40), người làm/IP/UA từ header
    FS-->>BE: 201 {flag}
    BE-->>FE: 201 {flag} — [v4.5] S1 đọc lại view của CHÍNH nó, cùng hình với GET

    Note over FE,FS: Sửa rule — theo TỪNG environment

    FE->>BE: PUT /projects/:id/flags/:flagId/envs/:envId/rules<br/>{rules[], lastKnownUpdatedAt}
    BE->>BE: [v4.5] (project, flag, env) thuộc nhau? không ⇒ 404 TRƯỚC khi gọi S2
    BE->>BE: env.is_production ? requireProjectRole(MAINTAINER) : DEVELOPER
    BE->>FS: PUT /internal/flag-envs/:id/rules
    FS->>DB: So sánh FlagEnvConfig.updated_at với lastKnownUpdatedAt
    alt Xung đột — người khác vừa lưu
        FS-->>BE: 409 OPTIMISTIC_LOCK + bản mới nhất (rule không kèm bucket_salt)
        BE-->>FE: [v4.5] chuyển nguyên vẹn — Portal hiện diff
    else Không xung đột
        FS->>DB: Validate: variant trong serve thuộc đúng flag;<br/>nếu serve là distribution thì tổng weight = 100000
        FS->>DB: Sinh bucket_salt cho rule MỚI
        Note over FS: Rule cũ GIỮ NGUYÊN bucket_salt<br/>→ đổi trọng số không xáo lại nhóm người dùng (I1)
        Note over FS,DB: THỨ TỰ TRANSACTION BẮT BUỘC (ADR-05):<br/>1. UPDATE environments SET config_version = config_version + 1 ... RETURNING → v<br/>2. Thay đổi thật (xóa rule cũ, chèn rule mới)<br/>3. Cập nhật config_hash = sha256(snapshot chuẩn hóa)<br/>4. INSERT config_change_log mang ĐÚNG v — ghi CUỐI CÙNG
        FS->>AUD: flag.rule.update (before/after đã redact, không bucket_salt) — [v4.5] trong bước 2, cùng transaction (I40)
        FS->>DB: NOTIFY flag_changed — TRONG transaction, chỉ ĐÁNH THỨC, không mang dữ liệu [v4.1]
        FS->>DB: COMMIT — notification chỉ được giao lúc này
        FS-->>BE: 200 {rules, updatedAt}
        BE-->>FE: 200 {rules, updatedAt} — S1 đọc lại view của nó, không bucket_salt
    end

    Note over FE,APP: Bật flag ở một environment

    FE->>BE: PATCH /projects/:id/flags/:flagId/envs/:envId {isEnabled: true}
    BE->>BE: [v4.5] (project, flag, env) thuộc nhau? không ⇒ 404 TRƯỚC khi gọi S2
    BE->>BE: env.is_production ⇒ MAINTAINER; mọi thay đổi trừ TẮT (bật, đổi variant mặc định)<br/>cần confirmFlagKey = key của flag, thiếu/sai ⇒ 428 CONFIRMATION_REQUIRED.<br/>Luật nhìn REQUEST, không nhìn trạng thái S1 đọc ngoài khoá. TẮT không hỏi — kill-switch [v4.5]
    BE->>FS: PATCH /internal/flag-envs/:id
    FS->>DB: Cùng thứ tự transaction như trên — audit flag.env.update và NOTIFY đều nằm trong transaction
    alt SDK dùng SERVER key — local evaluation
        FS->>APP: SSE flag_changed mang DELTA (chỉ tới SDK có key của ĐÚNG env này)
        Note over APP: Áp delta, kiểm con trỏ liên tục;<br/>hổng hoặc lệch config_hash ⇒ tự lấy snapshot (ADR-05)
    else SDK dùng CLIENT key — remote evaluation OFREP
        FS->>APP: SSE mode=notify — CHỈ báo "cấu hình đã đổi"
        APP->>FS: POST /ofrep/v1/evaluate/flags {context}
        FS-->>APP: ResolutionDetails đã đánh giá
        Note over FS,APP: KHÔNG rule nào rời server (ADR-03).<br/>Cùng một evaluator với SERVER nên kết quả giống hệt (I26)
    end
    BE-->>FE: 200 OK

    Note over APP,FS: Telemetry ngược chiều

    APP->>FS: POST /sdk/stats (mỗi 60s, tổng hợp)
    FS-->>APP: [v4.9] 202 { accepted, ignored }
    FS->>DB: [v4.9] gộp theo replica, UPSERT FlagEvaluationStat theo lô 15s
    Note over FS: Nền tảng cho cảnh báo stale flag (§6.7)
```

> **Bật flag ở `dev` không ảnh hưởng `prod`** — đây là khác biệt cốt lõi so với v2, nơi flag chỉ có một trạng thái duy nhất cho cả project.

**Vì sao thứ tự bốn bước trong transaction là bắt buộc [v4]:**

| Nếu làm sai thứ tự | Hậu quả |
| ------------------ | -------- |
| Khóa hàng `Environment` **không** phải thao tác đầu tiên | Hai transaction sửa hai flag khác nhau của cùng environment có thể khóa chéo nhau qua các hàng rule ⇒ deadlock. Khóa hàng `Environment` trước biến nó thành **điểm tuần tự hóa duy nhất** |
| Ghi outbox **trước** khi biết `config_version` mới | Dòng outbox mang version cũ; replica áp delta rồi thấy con trỏ không khớp và rơi về snapshot mỗi lần đổi flag, tầng 2 trở thành vô dụng |
| Cấp `config_version` **ngoài** row-lock | Mất bảo đảm "thứ tự version = thứ tự commit", tức là mất chính lý do v4 chọn `config_version` thay `xid8` (ADR-05) |
| Quên cập nhật `config_hash` | Replica áp delta sai nội dung nhưng đúng số vẫn qua được kiểm tra, hỏng âm thầm. `config_version` là số đếm, chỉ `config_hash` mới là checksum nội dung |

**Ranh giới Service 1 ↔ Service 2 của Luồng 4 [v4.5]:**

| Quyết định | Lý do |
| ---------- | ----- |
| Audit do S2 ghi trong transaction của thay đổi, S1 chỉ chuyển người làm/IP/UA qua header | S1 ghi SAU khi S2 commit thì S1 hỏng giữa chừng là mất dấu; ghi TRƯỚC thì S2 lùi mà audit vẫn còn — dual-write mà §1.2 cấm (**I40**) |
| S1 kiểm sở hữu (project, flag, env) trước khi gọi S2 | S2 không biết env-config thuộc project nào; thiếu bước này, người của project A sửa được flag của project B bằng id đoán được |
| Quyền theo env kiểm ở service, không phải middleware | Mức cần (DEVELOPER hay MAINTAINER) chỉ biết sau khi đọc `Environment.is_production`. Đổi `lifecycle_status`/`stickiness_attribute` = MAINTAINER vì tác động mọi env |
| Chỉ 404/409/422 của S2 tới Portal nguyên vẹn (mã, `current`, `resourceId`) | Đó là trả lời có nghĩa cho người dùng. 400/401/403 từ S2 là hai service lệch hợp đồng hoặc cấu hình ⇒ log error, 500 — chuyển 401 tới Portal là đăng xuất người dùng vì lỗi của máy chủ. 404 "không có route" mang slug riêng (`route-not-found`) nên cũng bị coi là lệch hợp đồng, không phải "không tìm thấy flag". 5xx/mạng ⇒ 503 `PROVIDER_UNAVAILABLE`. **[v4.9]** Bulk archive áp luật này cho TỪNG flag: 404/409/422 của flag đó đi vào `results`; 400/401/403 ⇒ dừng lô ngay và trả 500; 5xx hay lỗi mạng ⇒ dừng lô và trả 503 kèm số flag đã áp dụng được |
| Ghi xong, S1 trả view của CHÍNH nó (`{flag}`, `{env}`, `{rules, updatedAt}`) chứ không trả body của S2 | POST/PATCH cùng hình với GET; hình nội bộ của S2 (`bucketSalt`) không có đường lên Portal. 2xx mà body không đọc được ⇒ 503 nói rõ "thay đổi có thể đã được áp dụng" |
| Hạn chờ lời gọi ghi 30 s (`INTERNAL_CALL.configWriteTimeoutMs`) | Lớn hơn ngân sách transaction của S2 (20 s + 5 s chờ kết nối): S1 không được báo 503 cho một thay đổi S2 đã commit |
| Xác nhận bằng gõ lại key (`confirmFlagKey`), không phải `confirm: true` | Một boolean gửi mù được; gõ lại key thì người dùng phải đọc tên flag. **[v4.9]** Archive hàng loạt xác nhận bằng gõ lại TÊN PROJECT (`confirmProjectName`), không phải số lượng: một con số thì client tự tính được, tức gửi mù được đúng như loại mà hàng này bác bỏ; tên project buộc người dùng đọc mình đang tác động vào đâu. Thiếu/sai ⇒ 428 `CONFIRMATION_REQUIRED` để Portal biết mở hộp xác nhận |
| Khi nào hỏi xác nhận: theo REQUEST, không theo trạng thái | Production: mọi thay đổi env trừ TẮT; mọi lần đổi vòng đời/stickiness, **[v4.9]** kể cả archive hàng loạt. Luật "flag đang tắt thì bật mới hỏi" dựa vào trạng thái S1 đọc NGOÀI khoá của S2 — một form cũ bật lại được flag vừa bị kill-switch mà không ai hỏi. Sửa rule ở production không hỏi: PUT đã mang optimistic lock và Portal hiện diff trước khi lưu (§16) |

### 8.5 Luồng 5 — Progressive Rollout

```mermaid
sequenceDiagram
    participant Dev as Developer Portal
    participant BE as udp-core-backend
    participant S3 as pd-controller
    participant MP as MetricsProvider
    participant S2 as flag-service
    participant APP as App (SDK + hook)
    participant K8S as K8s Cluster

    Dev->>BE: POST /projects/:id/rollouts {scope, envId, strategy, thresholds,<br/>stepPercent, stepIntervalSeconds, analysisIntervalSeconds}
    BE->>BE: requireProjectRole(MAINTAINER, §2.2); flag/rule/variant thuộc env của project,<br/>flag đang BẬT, rule phân phối hai nhánh (canaryPairOf — cùng định nghĩa với S3)
    BE->>MP: [v4.4] probe PHA 1 — WORKLOAD có lưu lượng không? (KHÔNG kiểm ff ở đây:<br/>hook chỉ gắn nhãn cho flag đã track, và flag chưa được track)
    alt hasSeries = false
        BE-->>Dev: 422 METRICS_NOT_AVAILABLE — workload chưa xuất metric (thiếu middleware),<br/>kèm đúng đoạn code cần thêm
    else Sẵn sàng
        BE->>BE: Validator ép metricWindowSeconds >= 4 x scrapeInterval đo trên chính workload
        BE->>BE: INSERT RolloutSession PENDING — baseline = trọng số hiện tại (làm tròn XUỐNG),<br/>current_traffic = baseline, LEASE KHAI SINH (S3 chưa claim được). Trùng flag ⇒ 409 ROLLOUT_IN_PROGRESS + resourceId
        opt scope = FLAG_LEVEL
            BE->>S2: POST /internal/rollouts/:id/track — thêm flag vào trackedFlags
            S2->>S2: Từ chối nếu env đã có 3 flag đang track (trần cardinality §6.6)
            S2->>S2: [v4.5] Từ chối (409) nếu flag không còn ACTIVE — đọc dưới khoá env, đóng race với archive (§6.7)
            S2-->>APP: SSE flag_changed (kind trackedFlags) — SDK bắt đầu gắn nhãn ff cho flag này
        end
        alt track hỏng (409 LIMIT, S2 không phản hồi)
            BE->>BE: [v4.4] bù trừ — DELETE đúng hàng vừa tạo (lease khai sinh vẫn của mình, version = 0);<br/>không xoá được ⇒ intent ROLLBACK (huỷ). KHÔNG BAO GIỜ trả 201 cho flag không được gắn nhãn
            BE-->>Dev: 409 TRACKED_FLAG_LIMIT / 503 PROVIDER_UNAVAILABLE
        else
            BE-->>Dev: 201 {rollout}
        end
    end

    loop Vòng quét mỗi 5 giây (LOOP_INTERVAL_MS), hoặc khi nhận NOTIFY rollout_intent
        S3->>S3: claim lease — FOR UPDATE SKIP LOCKED, gồm cả PAUSED;<br/>không lấy được thì bỏ qua ngay, không chờ
        S3->>S3: Mở fence; renew lease mỗi 20s, renew thất bại ⇒ fence.abort()

        S3->>S3: 1. Có intent chưa xử lý? → thực thi rồi kết thúc vòng
        S3->>S3: 2. PAUSED → dừng. [v4.4] PENDING vừa HOLD trong analysis_interval → dừng (cùng nhịp bước 4). PENDING → start(): đọc baseline_percentage (S1 ghi lúc tạo; NULL ⇒ HOLD),<br/>[v4.4] probe PHA 2 — lưu lượng mang nhãn ff của flag? chưa ⇒ HOLD (track lại nếu chưa gắn nhãn),<br/>quá labelWaitSeconds ⇒ FAILED/EXPIRED; có ⇒ áp bậc đầu
        S3->>S3: 3. Quá max_duration → FAILED/EXPIRED, CÓ revert về baseline
        S3->>S3: 4. Chưa tới analysis_interval kể từ lần đo trước → dừng vòng

        Note over S3,MP: PHÂN TÍCH CHẠY MỖI analysis_interval (30s),<br/>ĐỘC LẬP với step_interval (300s).<br/>v3 để dwell chặn trước phân tích nên sau mỗi promote<br/>không có phép đo nào trong 5 phút — MTTD tối thiểu 10 phút
        S3->>MP: Đo canary VÀ baseline trong cùng cửa sổ<br/>FLAG_LEVEL: ff="key=on" so với ff="key=off", CÙNG service_version<br/>SERVICE_LEVEL: version mới so với version cũ
        Note over MP: Chỉ đo khi cửa sổ nằm TRỌN sau last_step_at + window + scrapeLag,<br/>nếu không phép đo đầu tiên lẫn dữ liệu của bậc trước

        alt hasData = false
            S3->>S3: HOLD — KHÔNG BAO GIỜ coi là 0 lỗi (I7)
        else requestCount < warm_up_requests
            S3->>S3: HOLD — hiển thị "34/100 request" lên Portal
        else Không vượt ngưỡng
            S3->>S3: last_decision = PROMOTE-OK, breachStreak reset
            opt Đã ở bậc hiện tại >= step_interval
                S3->>S3: fence.assert() TRƯỚC mọi side effect
                alt scope = FLAG_LEVEL
                    S3->>S2: PATCH /internal/rules/:id + If-Match "<sessionId>:<version>"
                    S2->>S2: Từ chối nếu version cũ; nếu OK thì transaction 4 bước, SSE
                else scope = SERVICE_LEVEL udp-driven
                    S3->>K8S: Đọc status.currentStepIndex rồi mới promote đúng một bậc
                else scope = SERVICE_LEVEL tool-driven
                    S3->>K8S: CHỈ đọc status để mirror — không ghi gì (I5)
                end
                S3->>S3: updateIfVersion(...) SAU side effect, rồi ghi RolloutEvent(PROMOTE, AUTO)
            end
        else Vượt ngưỡng
            S3->>S3: Chỉ đếm liên tiếp khi hai phép đo cách nhau >= 1 cửa sổ (không chồng lấn)
            S3->>S3: Lần 1 → HOLD, last_decision.breachStreak = 1
            S3->>S3: Đủ maxConsecutiveBreaches → ROLLBACK
            S3->>S2: Về BASELINE_PERCENTAGE, không phải về 0<br/>(flag đã ổn định ở 30% thì rollback không được tắt luôn 30% đó)
            S3->>S3: status = FAILED, fail_reason = AUTO_ROLLBACK
            S3->>S3: RolloutEvent(ROLLBACK) + DeploymentEvent(ROLLBACK, rollout_session_id)
            S3->>S2: POST /internal/flag-envs/:configId/untrack — gỡ nhãn, trả lại trần cardinality
        end
    end

    Note over Dev,S3: Manual Override — qua intent, không gọi thẳng K8s

    Dev->>BE: POST /rollouts/:id/actions {action: ROLLBACK}
    BE->>BE: Ghi RolloutEvent(ROLLBACK, is_intent = true, actor_user_id)
    BE->>BE: NOTIFY rollout_intent — đánh thức S3 ngay
    BE-->>Dev: 202 Accepted — "đang thực hiện"
    S3->>S3: Đọc intent, thực thi trên cluster/flag
    S3->>BE: Ghi event thực thi, status = FAILED, fail_reason = MANUAL
    Dev->>BE: Portal cập nhật trạng thái qua polling/SSE
```

> **`202 Accepted` chứ không phải `200 OK`:** Portal không tự apply, nên không thể khẳng định "đã xong" tại thời điểm trả về. UI hiển thị trạng thái *đang thực hiện* cho tới khi thấy event thực thi tương ứng — trung thực với những gì hệ thống thật sự bảo đảm.

### 8.6 Luồng 6 — Day-2: nâng cấp và phát hiện trôi cấu hình [NEW v4]

§5.2 định nghĩa `upgrade()` và `detectDrift()` nhưng v3 không có luồng nào gọi chúng, nên trên thực tế một domain sau khi `ACTIVE` là **đóng băng vĩnh viễn**: không nâng được chart, không biết ai đã `kubectl edit` vào tooling của mình. Với một nền tảng tự nhận là quản lý vòng đời DevOps, đó là lỗ hổng lớn hơn nó trông có vẻ.

```mermaid
sequenceDiagram
    participant CRON as Cron trong pg-boss
    participant FE as FE Portal
    participant BE as udp-core-backend
    participant JOB as pg-boss worker
    participant DA as Domain Adapter
    participant K8S as K8s Cluster

    Note over CRON,K8S: A — PHÁT HIỆN TRÔI (chạy nền, mỗi 6 giờ)

    CRON->>JOB: enqueue DRIFT_SCAN cho từng project ACTIVE
    loop Mỗi DomainConfig có domain_status = ACTIVE
        JOB->>DA: detectDrift(ctx, config)
        DA->>K8S: helm diff / so spec của CR với cấu hình mong muốn
        alt drifted = true
            JOB->>BE: Ghi DomainConfig.last_error = {drift: details}
            BE->>FE: Badge "Đã trôi cấu hình" + nút xem diff
            Note right of BE: KHÔNG tự sửa. Trôi có thể là người vận hành<br/>cố ý vá nóng; tự ghi đè là phá việc của họ
        end
    end

    Note over FE,K8S: B — NÂNG CẤP (do người dùng bấm)

    FE->>BE: POST /projects/:id/domains/:type/upgrade {toVersion}
    BE->>BE: requireProjectRole(MAINTAINER); env production cần xác nhận hai bước
    BE->>BE: Adapter mới có đổi capability provides/requires không?
    alt Có đổi
        BE->>BE: Chạy lại validateAndOrder với khai báo MỚI
        alt Tổ hợp không còn hợp lệ
            BE-->>FE: 422 {code, hint} — chặn TRƯỚC khi chạm cluster
        end
    end
    BE->>JOB: enqueue DOMAIN_APPLY {op: upgrade}
    BE-->>FE: 202 {jobId}

    JOB->>BE: domain_status = DEPLOYING
    JOB->>DA: upgrade(ctx, config, fromVersion)
    DA->>K8S: helm upgrade --install, chờ CRD mới sẵn sàng
    JOB->>DA: healthcheck(ctx)
    alt healthy = false
        JOB->>DA: upgrade(ctx, config, toVersion) ngược về fromVersion
        JOB->>BE: domain_status = ERROR, adapter_version GIỮ NGUYÊN bản cũ
    else healthy = true
        JOB->>BE: Cập nhật adapter_version, PERSIST CapabilityBinding mới
        opt Endpoint hoặc version của capability đã đổi
            loop Từng consumer theo topo order
                JOB->>DA: onDependencyChanged(ctx, config, bindingMới)
            end
        end
        JOB->>BE: domain_status = ACTIVE
    end
```

**Bốn quy tắc của luồng này:**

| Quy tắc | Lý do |
| ------- | ----- |
| **Phát hiện trôi không bao giờ tự sửa** | Trôi thường là người vận hành cố ý vá nóng lúc sự cố. Tự ghi đè lúc 3 giờ sáng là biến một sự cố thành hai. Portal hiển thị diff và để người quyết định |
| **Nâng cấp chạy lại validator trước khi chạm cluster** | Adapter phiên bản mới có thể đổi `provides`/`requires`. Ví dụ thật: nâng Prometheus lên bản đổi `metrics.query` từ `2.0.0` lên `3.0.0` sẽ phá `constraint: "^2"` của Flagger. Bắt ở validator thì người dùng thấy thông báo; không bắt thì canary analysis hỏng sau khi đã nâng xong |
| **Nâng cấp thất bại thì hạ về bản cũ, không để trạng thái lửng lơ** | `adapter_version` chỉ đổi **sau khi** healthcheck xanh. Cột này là thứ `detectDrift()` so sánh, sai nó thì mọi lần quét sau đều báo trôi giả. **[v4.12, Plan #61 61d-3a]** Nửa "hạ về" trước đây **không có hiệu lực**: registry nạp một bản adapter mỗi tool nên cổng `rollback` cắm cứng `FAILED`, và mọi lần thất bại ra `ROLLBACK_FAILED` với cụm không được hạ về. Giờ một adapter khai `upgradesFrom` cũng mang **định nghĩa** của bản cũ (toạ độ chart **và** `values` của nó — chart cũ bỏ qua khoá nó không biết trong im lặng, nên hạ về bằng giá trị của bản mới là hạ về sai), và `DomainAdapter.restoreTo?` là đường áp lại. Adapter không khai gì ⇒ `ROLLBACK_FAILED` y như trước, và đó là kết cục đúng cho ca đó |
| **Rebind sau nâng cấp dùng lại đúng cơ chế của CASE 3 (§8.2)** | Không viết đường thứ hai cho cùng một việc. Nâng cấp và đổi tool đều dẫn tới "binding đổi ⇒ consumer phải biết", nên chung một hàm |

**[v4.10] Ba tầng cưỡng chế "không bao giờ tự sửa", và mỗi tầng bắt một loại lỗi khác:**

| Tầng | Cơ chế | Bắt được gì |
| ---- | ------ | ----------- |
| Kiểu | `detectDrift(ctx: ReadOnlyAdapterContext)` (§5.2) | Một adapter *muốn* ghi thì không biên dịch được |
| Lúc chạy | `readOnlyContext()` trả về một client MỚI chỉ có `read` | Một lần lách bằng `as` thành `TypeError` tại chỗ, thay vì thành một lần ghi đè vào cluster của khách |
| Đếm | Bộ hợp đồng trao bối cảnh ĐẦY ĐỦ rồi đếm verb ghi | Adapter gian: phương thức trong TypeScript là song biến, nên tầng kiểu một mình không đủ |

**Hình dạng `last_error` mà job quét ghi:** `{ step: "DRIFT_SCAN", message, adapterResult, at }`, với `adapterResult` là `DRIFTED` (đã trôi thật) hoặc `FAILED` (không quét được). Hai giá trị đó là hai việc khác nhau, và gộp chúng lại làm badge nói sai về nguyên nhân — người vận hành sẽ đi tìm ai đã sửa tay một thứ mà chẳng ai sửa. Một lượt quét sạch chỉ dọn badge do **chính nó** ghi: `last_error` là cột dùng chung với luồng provisioning, nên xoá vô điều kiện sẽ mất lý do của một lần deploy thất bại.

**Ghi chỉ khi phán quyết ĐỔI.** Ba chu kỳ quét trên một domain đang trôi cho đúng một lần ghi. Không phải một tối ưu: `updated_at` là cột `@updatedAt`, nên ghi lại cùng một phán quyết mỗi 6 giờ làm cột "đổi lần cuối" của mọi domain nhảy bốn lần một ngày, và Portal hiện một domain không ai chạm tới như thể vừa có người sửa.

> **Quan hệ với rollout đang chạy:** nâng cấp một domain cung cấp `metrics.query` hoặc `traffic.control` trong khi có `RolloutSession` đang `IN_PROGRESS` ở project đó bị **từ chối** với 409. Nâng cấp nguồn metrics giữa chừng làm cửa sổ so sánh của §7.4 không còn cùng một hệ quy chiếu, và một quyết định rollback dựa trên hai nguồn khác nhau là quyết định không có ý nghĩa.

---

## 9. API Endpoints tổng hợp

### Service 1 — udp-core-backend

```
Auth
────────────────────────────────────────────────────────────────
POST   /api/v1/auth/register              [v4.12] body có acceptTerms: true (ô đồng ý Điều khoản, Plan #60)
POST   /api/v1/auth/login
POST   /api/v1/auth/logout
GET    /api/v1/auth/me                    hydrate authStore khi refresh trang
POST   /api/v1/auth/refresh               cấp udp_access mới từ cookie udp_refresh
GET    /api/v1/auth/options               [v4.12] công khai: { passwordReset, github } — cách đăng nhập đang bật
POST   /api/v1/auth/password/forgot       [v4.12] luôn 202 như nhau; thư có /reset-password#<token> (30 phút, một lần)
POST   /api/v1/auth/password/reset        [v4.12] { token, password } ⇒ 204, thu hồi mọi phiên; token hỏng ⇒ 404
GET    /api/v1/auth/github/start          [v4.12] ?intent=login|register&acceptTerms=1&redirectTo= ⇒ 302 GitHub, cookie state đã ký
GET    /api/v1/auth/github/callback       [v4.12] ⇒ 302 về Portal; lỗi là mã trên query (oauth=email_taken|no_account|no_email|denied|failed)

Project — Configuration Phase
────────────────────────────────────────────────────────────────
POST   /api/v1/projects                   tạo project + 3 environment mặc định
PUT    /api/v1/projects/:id/cloud
POST   /api/v1/projects/:id/cloud/validate
POST   /api/v1/projects/:id/cloud/preflight    [NEW] liệt kê quyền IAM còn thiếu
PUT    /api/v1/projects/:id/domains
POST   /api/v1/projects/:id/domains/validate   [NEW] chạy capability validator, không lưu
GET    /api/v1/projects/:id/preview            gồm estimatedCost + deployOrder

Project — Provisioning Phase
────────────────────────────────────────────────────────────────
POST   /api/v1/projects/:id/provision          → 202 {jobId}
GET    /api/v1/projects/:id/jobs               [NEW] lịch sử job
GET    /api/v1/projects/:id/jobs/:jobId        [NEW] state + sổ ProvisionedResource + tiến trình
GET    /api/v1/projects/:id/jobs/:jobId/stream [NEW] SSE log tiến trình provisioning
POST   /api/v1/projects/:id/jobs/:jobId/retry  [v4.11, Plan #40, D-P31] OWNER. CHỈ job
                                               ENVIRONMENT_APPLY đã FAILED: job mới cùng thay đổi
                                               (job idempotent) ⇒ 202. Loại khác ⇒ 409
                                               job-not-retryable — PROVISION chạy lại bằng
                                               POST /provision, DOMAIN_APPLY bằng PUT /domains (D-P19)
POST   /api/v1/projects/:id/jobs/:jobId/cancel [NEW] hủy + chạy compensation. [v4.11] CHỈ job
                                               PROVISION (job duy nhất có nhánh hủy hợp tác);
                                               loại khác ⇒ 409 job-not-cancellable, `cancellable`
                                               trên dây là false

Project — General
────────────────────────────────────────────────────────────────
GET    /api/v1/projects?limit=&offset=          [v4.11, Plan #41] theo trang (limit ≤ 100, mặc
                                               định 50); trả {projects, total}
GET    /api/v1/projects/:id                   [v4.11, Plan #45, D-P33] phong bì chi tiết mang thêm
                                               cluster {clusterId, apiEndpoint, provider, region} | null
                                               — địa chỉ, không caData, không token
GET    /api/v1/projects/:id/stream             [v4.11, Plan #41, D-P32] VIEWER, SSE cho Portal:
                                               `flag_changed` {environmentId, configVersion} khi
                                               config_version của một env tiến; `ready` khi mở;
                                               heartbeat 15 giây. Portal CHỈ invalidateQueries
PATCH  /api/v1/projects/:id/quota              [NEW] OWNER chỉnh trần tài nguyên
PATCH  /api/v1/projects/:id/ttl                [NEW] gia hạn expires_at
DELETE /api/v1/projects/:id                    soft-delete + enqueue teardown

Environment                                                   [NEW]
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/environments          VIEWER; theo rank
POST   /api/v1/projects/:id/environments          [v4.11, Plan #40, D-P31] OWNER, Idempotency-Key.
                                                  Body {name, isProduction?, autoDeploy?}: tên là
                                                  nhãn DNS ≤ 12 ký tự, BẤT BIẾN; trần 8 mỗi project
                                                  (environment-limit). Sau khi ghi hàng: S2 backfill
                                                  (hỏng ⇒ xoá hàng, 503). Project có cluster ⇒ job
                                                  ENVIRONMENT_APPLY ADD. 201 {environment, job|null}
PATCH  /api/v1/projects/:id/environments/:envId   OWNER. CHỈ {isProduction?, autoDeploy?}; bật
                                                  production mà không nói autoDeploy ⇒ tắt (§8.3)
DELETE /api/v1/projects/:id/environments/:envId   OWNER. Xoá CỨNG có điều kiện, 409 kèm slug:
                                                  environment-last, -rollout-active, -flags-enabled
                                                  ("chặn nếu còn flag đang bật"), -has-history (đã có
                                                  audit hay deploy trỏ tới — lịch sử append-only giữ
                                                  environment bằng Restrict). Có cluster ⇒ hàng xoá
                                                  CÙNG transaction tạo job REMOVE mang bản chụp ⇒ 202
                                                  {job}; không ⇒ 200 {job: null}

SDK Key                                                       [NEW]
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/environments/:envId/keys      [v4.9] VIEWER; keySuffix, maskedKey
                                                    (udp_sk_… / udp_ck_… + 6 ký tự cuối), lastUsedAt,
                                                    status — KHÔNG bao giờ trả key_hash
POST   /api/v1/projects/:id/environments/:envId/keys      trả plaintext ĐÚNG MỘT LẦN. [v4.9] OWNER;
                                                    Cache-Control: no-store; KHÔNG nhận Idempotency-Key;
                                                    422 QUOTA_EXCEEDED khi env đã đủ 20 khoá còn sống
DELETE /api/v1/projects/:id/environments/:envId/keys/:keyId   thu hồi (revoked_at). [v4.9] OWNER;
                                                    200 { key }, idempotent (lần hai giữ mốc CŨ);
                                                    ghi outbox sdkkey.revoked
                                                    Rotate = tạo mới + thu hồi cũ — KHÔNG có route riêng

Members                                                       [NEW]
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/members
POST   /api/v1/projects/:id/members            thêm người ĐÃ có tài khoản theo email; chưa có ⇒ 404
                                               và Portal đề nghị lời mời bằng đường dẫn [Plan #55]
PATCH  /api/v1/projects/:id/members/:userId    đổi project_role
DELETE /api/v1/projects/:id/members/:userId
POST   /api/v1/projects/:id/transfer-ownership

Lời mời bằng đường dẫn                                        [v4.11, Plan #55, D-P48]
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/invitations          OWNER; lời mời đang chờ (kể cả đã quá hạn —
                                                 Portal đánh dấu). Không bao giờ mang token
POST   /api/v1/projects/:id/invitations          OWNER; {email, projectRole ≠ OWNER} ⇒ 201
                                                 {invitation, token}: token `udp_inv_…` hiện ĐÚNG MỘT
                                                 LẦN, database giữ SHA-256. Mời lại cùng email thu hồi
                                                 lời cũ. Đã là thành viên ⇒ 409. KHÔNG nhận
                                                 Idempotency-Key (lớp đó lưu nguyên response = token)
DELETE /api/v1/projects/:id/invitations/:invId   OWNER; thu hồi ⇒ 204; không còn chờ ⇒ 404
POST   /api/v1/invitations/lookup                KHÔNG cần phiên, miễn CSRF (chỉ đọc); {token} ⇒
                                                 {target {kind, id, name, vai}, email, invitedBy {name},
                                                 expiresAt}. Sai/hết hạn/đã dùng/thu hồi ⇒ CÙNG 404.
                                                 Token đi trong THÂN, không trong URL (log truy cập)
POST   /api/v1/invitations/accept                đăng nhập + CSRF; email tài khoản phải trùng ⇒ 200
                                                 {target}; khác email ⇒ 403. Một lần; không hạ vai

Nhóm                                                          [v4.11, Plan #55, D-P48]
────────────────────────────────────────────────────────────────
GET    /api/v1/teams                             nhóm của người gọi {id, name, myRole, memberCount,
                                                 projectCount}
POST   /api/v1/teams                             {name} ⇒ 201; người tạo là OWNER nhóm
GET    /api/v1/teams/:teamId                     thành viên nhóm; kèm members và projects được cấp.
                                                 Người ngoài ⇒ 404 (guard `requireTeamRole`)
PATCH  /api/v1/teams/:teamId                     OWNER nhóm; đổi tên
DELETE /api/v1/teams/:teamId                     OWNER nhóm; cascade thành viên, grant, lời mời
POST   /api/v1/teams/:teamId/members             OWNER nhóm; {email, teamRole} — người đã có tài khoản
PATCH  /api/v1/teams/:teamId/members/:userId     OWNER nhóm; không hạ chủ nhóm cuối ⇒ 409
DELETE /api/v1/teams/:teamId/members/:userId     OWNER nhóm gỡ ai cũng được; MEMBER chỉ gỡ chính mình
                                                 (rời nhóm); chủ nhóm cuối ⇒ 409
GET|POST /api/v1/teams/:teamId/invitations       OWNER nhóm; như lời mời vào project, vai là teamRole
DELETE /api/v1/teams/:teamId/invitations/:invId  OWNER nhóm

Quyền của nhóm trên project                                   [v4.11, Plan #55, D-P48]
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/teams                VIEWER; nhóm có quyền, KÈM người của từng nhóm
POST   /api/v1/projects/:id/teams                OWNER; {teamId, projectRole ≠ OWNER} — người cấp phải
                                                 thuộc nhóm (không ⇒ 404); cấp trùng ⇒ 409
PATCH  /api/v1/projects/:id/teams/:teamId        OWNER; đổi vai của nhóm
DELETE /api/v1/projects/:id/teams/:teamId        OWNER; người chỉ vào qua nhóm mất quyền ngay

Domain
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/domains
GET    /api/v1/projects/:id/domains/:type
POST   /api/v1/projects/:id/domains/:type/retry   [v4.11, Plan #45, D-P33] MAINTAINER, {confirm?} (production
                                               ⇒ gõ tên domain, 428). Áp lại domain về cấu hình ĐANG
                                               lưu: job DOMAIN_APPLY `reapply` ⇒ 202 {job}. PENDING/
                                               DEPLOYING hay bản adapter lệch registry ⇒ 409
                                               domain-not-retryable (lệch bản là việc của upgrade);
                                               rollout sống ⇒ 409. "Thử lại" (ERROR/BLOCKED) và "Áp
                                               lại cấu hình mong muốn" (DRIFTED) cùng đi route này

Domain — Catalog                                              [v4: bỏ scope project]
────────────────────────────────────────────────────────────────
GET    /api/v1/domains/catalog                 Danh mục 16 domain + tool + capability,
                                               dựng TỪ adapter registry chứ không phải danh sách cứng.
                                               Đây là thứ khiến "thêm adapter = 0 file UI" đúng (§5.3).
                                               Route TĨNH, phải đăng ký TRƯỚC route động (§3.1).
                                               v3 để nó dưới /projects/:id/ nên vừa thừa scope,
                                               vừa đụng route /domains/:type

Domain — Day-2 (§8.6)                                         [NEW v4]
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/domains/:type/drift        kết quả quét gần nhất + diff
POST   /api/v1/projects/:id/domains/:type/drift        chạy detectDrift() ngay, không chờ cron
GET    /api/v1/projects/:id/domains/:type/versions     các bản adapter/chart nâng được. [v4.11, Plan #45]
                                                       {current, available[≤1]}: registry nạp MỘT bản mỗi
                                                       tool; mỗi bản kèm `changes` (capability so với
                                                       binding đang lưu) và `validation` (validator chạy
                                                       trên trạng thái đang lưu với khai báo mới)
POST   /api/v1/projects/:id/domains/:type/upgrade      → 202 {jobId}; chạy lại validator TRƯỚC;
                                                       409 nếu project đang có rollout IN_PROGRESS.
                                                       [v4.11, Plan #45] {confirm?, toVersion?}: toVersion
                                                       khác bản đang nạp ⇒ 409 domain-version-unavailable

Capability preference (§5.3)                                  [NEW v4]
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/capability-preferences
PUT    /api/v1/projects/:id/capability-preferences     giải AMBIGUOUS_PROVIDER; đổi lựa chọn
                                                       kích hoạt rebind consumer (§8.2 CASE 5)

Feature Flag (proxy sang Service 2)
────────────────────────────────────────────────────────────────
POST   /api/v1/projects/:id/flags                          {key, flagType, variants[], defaultVariantKey,
                                                    description?, [v4.9] permanent?} [v4.5];
                                                    permanent = DEVELOPER
GET    /api/v1/projects/:id/flags?envId=&limit=&offset=&search=&status=
                                                    [v4.9] &include=stats&tz= — include=stats thêm
                                                    daily14 (sparkline 14 ngày) và staleReasons.
                                                    [v4.11, Plan #41] &isEnabled=true|false (cần
                                                    envId); trả {flags, total} — total theo CÙNG bộ
                                                    lọc, Portal đếm bằng limit=1
GET    /api/v1/projects/:id/flags/:flagId
PATCH  /api/v1/projects/:id/flags/:flagId                  sửa định nghĩa, lifecycle_status. [v4.5] description =
                                                    DEVELOPER; lifecycle_status/stickiness = MAINTAINER,
                                                    + confirmFlagKey (428). [v4.9] permanent =
                                                    DEVELOPER; 409 FLAG_RECENTLY_EVALUATED khi
                                                    archive flag còn lượt đánh giá 7 ngày.
                                                    Response {flag} như GET
(không có DELETE)                                          [v4.9] flag không bao giờ bị xoá khỏi database
                                                    (§6.7): ARCHIVED là bia mộ, và lịch sử cùng audit phải
                                                    còn chỗ để trỏ tới
GET    /api/v1/projects/:id/flags/:flagId/variants         [NEW]
PUT    /api/v1/projects/:id/flags/:flagId/variants         [NEW] bulk replace. [v4.11, Plan #44] {lastKnownUpdatedAt,
                                                    variants[{id?, key, value}], defaultVariantKey?}; có id = sửa
                                                    TẠI CHỖ (rule và mặc định không mồ côi, I39); flag DRAFT =
                                                    DEVELOPER, đã phục vụ = MAINTAINER + confirmFlagKey (428);
                                                    BOOLEAN ⇒ 422; xoá variant còn được dùng ⇒ 409
                                                    VARIANT_IN_USE; rollout sống ⇒ 409; response {flag}
GET    /api/v1/projects/:id/flags/:flagId/envs             [NEW] trạng thái ở mọi env
PATCH  /api/v1/projects/:id/flags/:flagId/envs/:envId      [NEW] bật/tắt, default variant. [v4.5] production =
                                                    MAINTAINER; mọi thay đổi trừ TẮT cần confirmFlagKey (428)
GET    /api/v1/projects/:id/flags/:flagId/envs/:envId/rules [v4.5] {rules, updatedAt} — rule kèm id, KHÔNG
                                                    bucketSalt; updatedAt là lastKnownUpdatedAt của lần PUT
PUT    /api/v1/projects/:id/flags/:flagId/envs/:envId/rules [NEW] bulk + optimistic lock. [v4.5] rule gửi lại
                                                    id cũ thì GIỮ bucket_salt (I1); production = MAINTAINER
POST   /api/v1/projects/:id/flags/:flagId/evaluate         [NEW] thử đánh giá với context giả. [v4.6] VIEWER;
                                                    {envId, context} ⇒ {evaluation, rule?, configVersion,
                                                    draft} — rule khớp lấy từ CÙNG snapshot đã đánh giá
GET    /api/v1/projects/:id/flags/:flagId/stats            [NEW] eval count theo variant. [v4.9] VIEWER;
                                                    query envId, days ≤ 90, granularity hour (chỉ khi cửa
                                                    sổ ≤ 7 ngày) | day, tz (tên IANA hợp lệ)
GET    /api/v1/projects/:id/flags/stale                    [NEW] danh sách flag cần cleanup. [v4.9] VIEWER;
                                                    đăng ký TRƯỚC /:flagId
POST   /api/v1/projects/:id/flags/bulk-archive             [v4.9] MAINTAINER; ≤ 20 flag mỗi lô,
                                                    confirmProjectName (428 CONFIRMATION_REQUIRED); trả
                                                    { results: [{ flagId, ok, problem? }] }
POST   /api/v1/projects/:id/flags/:flagId/promote          [NEW] sao chép cấu hình dev → staging. [v4.11, Plan #44]
                                                    {fromEnvId, toEnvId, sourceUpdatedAt, lastKnownUpdatedAt,
                                                    confirmFlagKey?}: chép RULE bằng `planPromotion` của
                                                    `@udp/shared-types/promote` — CÙNG hàm Portal dựng diff;
                                                    rule khớp giữ id và salt đích (I1). Nguồn đổi ⇒ 409; đích
                                                    production = MAINTAINER + 428; 0 thay đổi ⇒ 200 không ghi;
                                                    trả {updatedAt, rules, diff, changes}

Segments                                                      [NEW]
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/segments                       [v4.9] VIEWER
GET    /api/v1/projects/:id/segments/:segmentId            [v4.9] VIEWER; kèm rule đang dùng nó
POST   /api/v1/projects/:id/segments                       [v4.9] DEVELOPER; 422 QUOTA_EXCEEDED khi vượt
                                                    100 segment hoặc 4 MiB tổng conditions mỗi project
PUT    /api/v1/projects/:id/segments/:segmentId            [v4.9] MAINTAINER (tác động MỌI env); 409
                                                    ROLLOUT_IN_PROGRESS khi rule dùng nó đang rollout
DELETE /api/v1/projects/:id/segments/:segmentId            [v4.9] DEVELOPER; 409 SEGMENT_IN_USE khi còn
                                                    rule dùng; project không có environment nào ⇒ 404

Progressive Delivery
────────────────────────────────────────────────────────────────
POST   /api/v1/projects/:id/rollouts                  {scope, envId, strategy, ...} [v4.4] MAINTAINER; FLAG_LEVEL
                                                      + CANARY hay [v4.11, Plan #46] ATTRIBUTE_SPLIT (rule
                                                      ATTRIBUTE_BASED/SEGMENT, một bậc); FLAG_LEVEL +
                                                      BLUE_GREEN ⇒ 422 "không áp dụng" (§7.2); 201 {rollout};
                                                      Idempotency-Key; 409 ROLLOUT_IN_PROGRESS + resourceId;
                                                      409 TRACKED_FLAG_LIMIT / 503 khi track hỏng (đã bù trừ).
                                                      [v4.11, Plan #51] SERVICE_LEVEL: {workloadName, imageTag,
                                                      controlMode (mặc định tool-driven), trafficMatch?
                                                      (ATTRIBUTE_SPLIT)}; tool từ binding traffic.control; 422
                                                      theo ma trận §7.2; 409 ROLLOUT_IN_PROGRESS khi workload
                                                      đang có session hay công cụ đang giữa một lượt
POST   /api/v1/projects/:id/rollouts/probe            [NEW] kiểm tra metrics trước khi tạo — [v4.4] pha 1 theo
                                                      workload, DEVELOPER, 200 {probe} kể cả khi không có series
                                                      (màn "Kiểm tra lại"), 503 khi nguồn metrics chết
GET    /api/v1/projects/:id/rollouts?envId=&status=&limit=&offset=
GET    /api/v1/projects/:id/rollouts/:rolloutId       RolloutDetailResponse, 50 event mới nhất
GET    /api/v1/projects/:id/rollouts/:rolloutId/events [NEW] nhật ký đầy đủ — [v4.4] ?limit=&before=<eventId>,
                                                      keyset theo (created_at, id): S1 ghi uuid v4, S3 ghi v7
POST   /api/v1/projects/:id/rollouts/:rolloutId/actions  → 202, ghi intent — [v4.4] MAINTAINER; 409 khi đã kết
                                                      thúc, khi PENDING mà không phải ROLLBACK, khi đã có intent chờ

Deployments
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/deployments?envId=
GET    /api/v1/projects/:id/deployments/latest?envId=   [v4.11, Plan #45] {deployment | null} — cùng bộ gom
                                                         với danh sách; thẻ Tổng quan (§10.6)
GET    /api/v1/projects/:id/deployments/:deploymentId/logs [v4.11, Plan #45] mọi sự kiện của một lần
                                                         deploy; `detail` = metadata đã qua redact()
POST   /api/v1/projects/:id/deployments/:deploymentId/approve   [v4.11] deploy chờ duyệt ⇒ chạy
GET    /api/v1/projects/:id/domains/CICD/webhook                [v4.11] đường webhook, secret đã sinh chưa
POST   /api/v1/projects/:id/domains/CICD/webhook-secret         [v4.11] sinh/xoay, hiện MỘT lần
GET    /api/v1/projects/:id/domains/CICD/pipeline-template      [v4.11] pipeline Golden Path (§11)
GET    /api/v1/projects/:id/golden-path                  [v4.11, Plan #48, D-P36] DEVELOPER. Cây §11.1 theo
                                                      runtime (nodejs, python; khác ⇒ 422) {runtime, slug,
                                                      files[], pipeline|null, notes[]} — pipeline của tool
                                                      CI/CD đang bật, image trỏ registry của binding
GET    /api/v1/projects/:id/repo-scan                    [v4.11, Plan #48] VIEWER. Lần quét MỚI NHẤT {scan|null}
POST   /api/v1/projects/:id/repo-scan                    [v4.11, Plan #48] DEVELOPER, {token?} (repo riêng tư,
                                                      không lưu). Chỉ project IMPORT_EXISTING (409); repo
                                                      github.com/gitlab.com qua API công khai (host khác 422);
                                                      phát hiện tám bước §11.2 + đề xuất, lưu `projects.repo_scan`
GET    /api/v1/projects/:id/metrics/dora              [v4] 5 chỉ số DORA từ Event Store:
                                                      deployment frequency, lead time for changes,
                                                      change failure rate, failed deployment
                                                      recovery time, và MTTR tách riêng cho
                                                      auto-rollback của C1 (rollout_session_id)
GET    /api/v1/projects/:id/metrics/red?envId&range   [v4.11, Plan #53, D-P44] VIEWER. range 1h|6h|24h|7d
                                                      (bước 60s|5m|15m|1h, ≤ 169 điểm). Request/giây,
                                                      tỉ lệ lỗi 5xx và p99 của từng workload (≤ 12) qua
                                                      binding metrics.query của env (MetricsSeriesProvider,
                                                      khuôn PromQL §7.4); null = không có dữ liệu (I7);
                                                      console: URL SaaS hoặc lệnh port-forward, kèm MÃ
                                                      công cụ `app` [Plan #54] (Portal đặt chữ). Không
                                                      nguồn ⇒ 409 metrics-not-enabled; cluster không tới
                                                      được ⇒ 503
GET    /api/v1/projects/:id/architecture              [v4.11, Plan #53, D-P43] VIEWER. Hệ thống đã dựng:
                                                      cloud, cluster, tài nguyên chưa DELETED, env +
                                                      workload (bản gần nhất theo deployment_events),
                                                      công cụ đang bật (bậc deploy, trạng thái, drift) và
                                                      cạnh tiêu thụ → cung cấp theo `chosen` của resolver;
                                                      [Plan #57, D-P50] deploys[]: kết cục deploy 14 ngày UTC
                                                      trên mọi env (cùng dailyOutcomes của E10)
GET    /api/v1/projects/:id/cost?days=                [v4.11, Plan #38] MAINTAINER. Chi phí ĐO được theo
                                                      env; [Plan #53] thêm daily[] (tổng các ngày = totalUsd)

Trang chủ developer                                           [v4.11, Plan #53]
────────────────────────────────────────────────────────────────
GET    /api/v1/home                                   requireAuth. Project của người gọi (lọc theo
                                                      membership trong truy vấn, PLATFORM_ADMIN không có
                                                      đặc quyền), rollout đang chạy (≤ 20), việc cần xử lý
                                                      (deploy chờ duyệt, domain lỗi hay lệch, job gần nhất
                                                      lỗi, project hết hạn trong 48 giờ, rollout tạm dừng),
                                                      deploy 14 ngày

Audit                                                         [NEW]
────────────────────────────────────────────────────────────────
GET    /api/v1/projects/:id/audit?action=&actor=&from=&to=&limit=&offset=
                                                      [v4.11, Plan #53] trả kèm total (theo bộ lọc)

Webhooks
────────────────────────────────────────────────────────────────
POST   /api/v1/webhooks/cicd/:projectId/:provider   [v4.11, D-P27] verify ủy quyền cho CI/CD
                                                    adapter; project trong đường dẫn để tra secret
                                                    TRƯỚC khi đọc thân (§8.3). 200 trùng / thất bại
                                                    đã ghi, 202 đã nhận deploy / chờ duyệt

Internal — chỉ Service 2 và Service 3 gọi                      [NEW v4]
       Xác thực: SA token + TokenReview (§12), KHÔNG phơi ra Internet,
       NetworkPolicy chỉ cho phép pod của S2/S3
       [v4.12, Plan #66] HIỆN TRẠNG: chỉ Service 3 gọi (Service 2 không gọi
       route nào của S1). Phục vụ CHỈ ở cổng nội bộ CORE_BACKEND_INTERNAL_PORT
       (cổng công khai trả 404 như route không tồn tại); NetworkPolicy
       core-backend-ingress chỉ mở cổng đó cho pod pd-controller. [Plan #67]
       token chiếu của SA pd-controller + TokenReview, cộng bí mật (§12 T12)
────────────────────────────────────────────────────────────────
POST   /internal/clusters/:clusterId/token     ADR-06. Body {serviceAccount: workload |
                                               traffic | tooling}. Trả {apiEndpoint, caData,
                                               token, expiresAt} sống 1 giờ.
                                               S1 xác định danh tính bên gọi bằng TokenReview
                                               và TỪ CHỐI nếu xin SA không thuộc về mình —
                                               Service 3 chỉ lấy được `traffic` (§12.2, T12).
                                               [v4.11, Plan #51, D-P39] `:clusterId` = id
                                               project (1 project BYOC : 1 cluster). Xác thực
                                               là bí mật nội bộ (§16), nên route cấp CHỈ
                                               `traffic` cho mọi bên gọi (403 cho hai SA kia);
                                               expiresAt kẹp ≤ 1 giờ (I24c)
                                               Nhờ endpoint này Service 3 KHÔNG cần và KHÔNG
                                               được giải mã CloudCredential. Token không bao
                                               giờ ghi xuống DB hay đĩa (I24)
GET    /internal/environments/:envId/metrics-source
                                               [v4.11, Plan #39, D-P30] Siêu dữ liệu nguồn
                                               metrics.query của environment (providerId,
                                               capabilityVersion, scrapeLagSeconds) — không khoá
POST   /internal/environments/:envId/metrics   [v4.11, D-P30] MỘT phép đo (errorRate,
                                               latencyP99, requestCount, errorCount, custom,
                                               probe) mà S1 thực thi trên nguồn của env: khoá
                                               SaaS và đường proxyService tới Prometheus trong
                                               cluster không rời S1. Bên gọi: Service 3

Admin (platform_role = PLATFORM_ADMIN)
────────────────────────────────────────────────────────────────
GET    /api/v1/admin/overview                 [v4.11, Plan #53, D-P42] số liệu nền tảng từ database:
                                              người dùng, project theo trạng thái và cloud, job lỗi,
                                              tài nguyên mồ côi + USD/giờ, 10 công cụ bật nhiều nhất,
                                              deploy 7 ngày, pg_database_size
GET    /api/v1/admin/platform                 [v4.11, Plan #53, D-P42] cụm chạy UDP, đọc bằng
                                              ServiceAccount CHỈ-ĐỌC: node (CPU, RAM qua
                                              metrics-server), PVC của PostgreSQL, CronJob sao lưu,
                                              Certificate, UDP_RELEASE; mỗi tín hiệu độc lập, đọc
                                              không được ⇒ unavailable kèm lý do (NOT_IN_CLUSTER,
                                              NOT_CONFIGURED, FORBIDDEN, UNAVAILABLE)
GET    /api/v1/admin/users?search=&platformRole=&order=&limit=&offset=   [Plan #53] kèm total; [Plan #60] lọc vai, order=asc|desc
PATCH  /api/v1/admin/users/:id/platform-role
GET    /api/v1/admin/projects?status=&search=&order=&limit=&offset= [Plan #53] kèm total; [Plan #60] search = tên hoặc email chủ; mỗi dòng kèm latestProblemJob
GET    /api/v1/admin/credentials              chỉ metadata + fingerprint, không giải mã
GET    /api/v1/admin/jobs?state=&limit=&offset=      [NEW] job hỏng toàn hệ thống; [Plan #53] total
GET    /api/v1/admin/orphan-resources         [NEW] quét theo tag udp.project
GET    /api/v1/admin/system/health
GET    /api/v1/admin/evidence/dora?days=7|30|90     [v4.11, Plan #56, D-P49] E10 của cả nền tảng: DORA của env
                                              production đầu tiên mỗi project còn sống (CÙNG computeDora
                                              với /metrics/dora) + kết cục deploy theo ngày UTC; cửa sổ
                                              canh theo ngày lịch (đúng `days` ngày, tới hết hôm nay)
```

### Service 2 — udp-feature-flag-service

```
SDK — app của developer gọi trực tiếp
       BẮT BUỘC header: Authorization: Bearer <sdk_key>
       project và environment được suy ra TỪ KEY, không từ query param
────────────────────────────────────────────────────────────────
GET    /sdk/config                     [UPDATED] thay cho /sdk/flags?projectId=
                                       Hỗ trợ If-None-Match → 304, trả ETag = config_version
                                       [v4.1] ETag PHẢI có ngoặc kép: `ETag: "47"`. Thiếu
                                       ngoặc thì client đúng chuẩn vẫn tự thêm vào
                                       `If-None-Match`, nên 304 không bao giờ khớp và
                                       polling fallback 30s tải full snapshot vĩnh viễn.
                                       Kèm `Cache-Control: private, no-cache` và
                                       `Vary: Authorization` — một URL DUY NHẤT phục vụ mọi
                                       environment (env suy từ key), nên cache dùng chung có
                                       thể trả cấu hình của env khác: đó là I14. Dùng
                                       `no-cache` chứ không `no-store`, vì `no-store` cấm
                                       luôn việc lưu — mà lưu chính là thứ làm 304 có nghĩa.
POST   /ofrep/v1/evaluate/flags        [v4.6] OFREP bulk — CLIENT key (§6.2 bảng hợp đồng);
                                       ETag theo (env, configVersion, context); 304
POST   /ofrep/v1/evaluate/flags/{key}  [v4.6] OFREP một flag — 404 FLAG_NOT_FOUND cho flag
                                       DRAFT hoặc không có
GET    /sdk/stream?since=<version>     [UPDATED] SSE; Last-Event-ID; heartbeat 20s;
                                       tự đẩy full snapshot nếu since đã lỗi thời
                                       [v4.1] CHỈ SERVER key (CLIENT `mode=notify` chờ
                                       OFREP). Hợp đồng event và luật con trỏ ở §6.3.
                                       400 con trỏ sai dạng; 429 + Retry-After khi vượt
                                       hạn mức mở stream hoặc trần stream/khoá; 503 +
                                       Retry-After khi replica đang tắt
POST   /sdk/stats                      [NEW] SDK báo cáo eval count tổng hợp mỗi 60s
                                       [v4.9] CHỈ SERVER key (CLIENT key ⇒ 401); body
                                       { counts: [{ flagKey, variant, count }] } ≤ 2 000 mục,
                                       trường lạ bị BỎ QUA (tương thích tiến, Lead #7);
                                       202 { accepted, ignored }; limiter riêng 1 000/phút/khoá

Internal — chỉ Core Backend và PD Controller gọi (mTLS hoặc shared secret)
[v4.12, Plan #66] cổng nội bộ FLAG_SERVICE_INTERNAL_PORT, NetworkPolicy chỉ mở cho hai pod đó; xác thực: [Plan #67] token chiếu của SA bên gọi (core-backend, pd-controller) + TokenReview, cộng bí mật dùng chung (mTLS không làm)
────────────────────────────────────────────────────────────────
POST   /internal/flags
PATCH  /internal/flags/:id
PUT    /internal/flags/:id/variants                [NEW] [v4.11, Plan #44] ADR-05 trên mọi env (`flag.updated`),
                                                   audit `flag.variants.update` cùng transaction, BẮT BUỘC
                                                   X-Udp-Actor-Id như bốn route ghi flag dưới đây
PATCH  /internal/flag-envs/:id                     [NEW] bật/tắt theo env. [v4.11, Plan #46, D-P34] bên gọi
                                                   thứ hai: Service 3 đổi default variant khi thi hành
                                                   ý định PROMOTE của ATTRIBUTE_SPLIT, mang
                                                   X-Udp-Actor-Id của ý định
PUT    /internal/flag-envs/:id/rules               [NEW] bulk + optimistic lock
                                                   [v4.5] Bốn route ghi flag ở trên (trừ variants) BẮT BUỘC
                                                   X-Udp-Actor-Id (thiếu ⇒ 400); IP/UA của người dùng
                                                   qua X-Udp-Client-Ip / X-Udp-User-Agent. S2 ghi audit
                                                   trong transaction của thay đổi (I40). PATCH flag đổi
                                                   vòng đời hoặc stickiness khi còn rollout sống ⇒
                                                   409 ROLLOUT_IN_PROGRESS + resourceId; chuyển vòng
                                                   đời ngoài sơ đồ §6.7 ⇒ 422; không đổi trường nào ⇒ 400
PATCH  /internal/rules/:ruleId                     [v4] PD Controller ramp serve.weights (C1).
                                                   BẮT BUỘC header If-Match: "<sessionId>:<version>";
                                                   S2 so với RolloutSession.version [v4.1] và trả 412
                                                   Precondition Failed nếu version đã cũ —
                                                   đây là chốt chặn worker tỉnh muộn (I17, I23)
POST   /internal/rollouts/:sessionId/track         [NEW v4] S1 gọi khi tạo rollout FLAG_LEVEL ([v4.4] và S3 ở
                                                   probe pha 2 khi flag của session PENDING chưa gắn nhãn):
                                                   thêm flag vào trackedFlags của environment,
                                                   đẩy xuống SDK qua stream (§6.3). 409 nếu env
                                                   đã đủ 3 flag (trần cardinality §6.6); [v4.5] 409
                                                   nếu flag không còn ACTIVE
POST   /internal/environments/:id/backfill      [v4.11, Plan #40] S1 gọi SAU khi tạo environment:
                                                   FlagEnvConfig TẮT cho mọi flag còn thiếu (kể cả
                                                   DRAFT), qua ADR-05 — một version, dòng
                                                   environment.backfilled. BẮT BUỘC X-Udp-Actor-Id.
                                                   Idempotent (không thiếu gì ⇒ không ghi, version
                                                   giữ nguyên). Không ghi audit_logs: environment vừa
                                                   tạo phải còn xoá được (§9 Environment)
POST   /internal/flag-envs/:id/untrack             [v4.3] Gỡ nhãn khi rollout kết thúc, dù thành
                                                   công hay thất bại — S3 gọi ngay khi đóng session
                                                   và ở lưới quét. Không gỡ thì trần cardinality bị
                                                   chiếm vĩnh viễn. Theo ENV-CONFIG, thay route
                                                   /internal/rollouts/:sessionId/untrack của v4: hàng
                                                   session có thể đã bị xoá, config thì S3 luôn biết.
                                                   Bỏ qua khi config còn session đang chạy; gọi lặp
                                                   vô hại. Config không còn ⇒ 200 skipped:"not-found"
                                                   (không còn nhãn nào để gỡ), nên với S3 mọi 404 là
                                                   lỗi thật. Hai route trả { flagKey, environmentId,
                                                   tracked, changed, skipped? } — không đổi gì không
                                                   tăng version
POST   /internal/flags/:id/evaluate                [NEW] đánh giá thử với context giả. [v4.6] snapshot đọc
                                                   thẳng database, KÈM flag DRAFT, không qua cache /sdk
GET    /internal/flags/:id/stats                   [NEW] [v4.9] query envId, days, granularity, tz ⇒
                                                   { series: [{ at, total, byVariant }], totals,
                                                   archive: { lastEvaluatedAt, archivableAfter, byEnv } }
GET    /internal/stale-flags?projectId=            [NEW] [v4.9] query limit ⇒ { flags: [{ flagId, key,
                                                   reasons[], lastEvaluatedAt }], warnings:
                                                   [clientTrafficUnobserved, telemetryGaps] }
GET    /internal/flag-stats/summary                [v4.9] sparkline daily14 + staleReasons cho tối đa
                                                   100 flag của ĐÚNG MỘT trang danh sách (V19)
POST   /internal/segments                          [v4.9] S1 gửi conditions đã kiểm; parser RIÊNG
                                                   (SEGMENT.internalBodyLimitBytes), mount trước parser 1 MB
PUT    /internal/segments/:id                      [v4.9] fan-out outbox sang MỌI environment của project
DELETE /internal/segments/:id                      [v4.9] 409 SEGMENT_IN_USE khi còn rule dùng
POST   /internal/sdk-keys                          [v4.9] nhận key_hash + key_suffix từ S1, KHÔNG bao
                                                   giờ nhận plaintext; trần 20 khoá sống mỗi environment
DELETE /internal/sdk-keys/:id                      [v4.9] thu hồi, ghi outbox sdkkey.revoked
                                                   [v4.9] Sáu route GHI mới ở trên BẮT BUỘC
                                                   X-Udp-Actor-Id (thiếu ⇒ 400), cùng luật với bốn
                                                   route ghi flag
```

> **`/internal/*` không được phơi ra Internet.** Trong cluster: NetworkPolicy chỉ cho phép Service 1 và Service 3 gọi; ngoài ra vẫn yêu cầu shared secret ở header để phòng trường hợp NetworkPolicy bị cấu hình sai. **[v4.12, Plan #66]** Hiện trạng: Service 1 và Service 2 nghe HAI cổng trên một app; `/internal/*` chỉ trả lời ở cổng nội bộ (3101, 3102 trong cụm), cổng công khai trả 404 y như route không tồn tại (`internalPortOnly`, `@udp/http`). NetworkPolicy `core-backend-ingress` và `flag-service-ingress` mở cổng công khai cho mọi nguồn (Traefik, NodePort, Prometheus, probe) và cổng nội bộ chỉ cho nhãn bên gọi: Service 1 ← Service 3; Service 2 ← Service 1, Service 3. `CORE_BACKEND_URL`, `FLAG_SERVICE_URL` trong cụm trỏ Service ClusterIP riêng `internal-core-backend`, `internal-flag-service`. **[v4.12, Plan #67, D-P59]** Danh tính bên gọi: mỗi lời gọi mang `Authorization: Bearer` - token chiếu của ServiceAccount bên gọi, audience theo đích (`udp:internal:core-backend`, `udp:internal:flag-service`) - và bên nhận hỏi `TokenReview`, chỉ nhận username trong `INTERNAL_CALLERS`; mount ở cấp app ngay sau `internalPortOnly`, trước parser. Header bí mật dùng chung giữ nguyên làm lớp thứ ba (và lớp duy nhất ngoài cụm, chế độ `INTERNAL_AUTH_MODE=secret`). **[v4.8]** Service 2 có thêm `GET /metrics` (cổng công khai, như S1/S3): bộ đếm §1.4 và bộ đếm E4 — ingress công khai KHÔNG route `/metrics`.

### Service 3 — udp-progressive-delivery-controller

```
Không phơi HTTP API nghiệp vụ. Ba endpoint vận hành [v4.2]:
GET    /healthz     liveness — không chạm database
GET    /readyz      readiness — SELECT 1 qua pool; 503 ngay khi đang tắt (Kubernetes ngừng gửi traffic)
GET    /metrics     Prometheus scrape — số session đang giữ lease, độ trễ vòng quét,
                    số lần claim thất bại, số quyết định theo loại, kết cục mỗi lượt
                    (udp_pd_sessions_processed_total{outcome}; [v4.3] "completed" tách khỏi
                    "promoted" cho bậc cuối DONE), udp_rollback_blocked_total,
                    udp_pd_fencing_violation_total, [v4.3] udp_pd_kill_switch_total{outcome},
                    udp_pd_untrack_total{outcome}, [v4.11] udp_pd_flagger_gate_total{gate,verdict}
POST   /webhooks/flagger/:sessionId/:gate
                    [v4.11, Plan #51] Webhook gate của Flagger (§7.3) — gate ∈ confirm-traffic-increase,
                    confirm-promotion, rollback; metadata.token = HMAC(bí mật nội bộ, session);
                    200 = cho đi, 403 = giữ, 401 token sai, 404 session lạ. Chỉ đọc database.
                    Cluster tenant gọi tới qua PD_CONTROLLER_WEBHOOK_URL

Đọc:      RolloutSession, DomainConfig, Project (Prisma, 30s hoặc khi nhận NOTIFY)
Ghi:      RolloutEvent (triggered_by = AUTO), cập nhật RolloutSession có optimistic lock
Gọi:      Kubernetes API (chỉ khi scope = SERVICE_LEVEL)
          Service 2 PATCH /internal/rules/:id (chỉ khi scope = FLAG_LEVEL) — 412 ⇒ token cũ;
            4xx khác ⇒ REJECTED, HOLD kèm lý do; mạng/hết giờ/5xx ⇒ FAILED, thử lại tới
            rollbackRetrySeconds rồi mới tới kill-switch (§7.6)
          [v4.4] Service 2 POST /internal/rollouts/:id/track — probe pha 2, CHỈ khi flag chưa gắn nhãn
          [v4.11, Plan #46] Service 2 PATCH /internal/flag-envs/:id {defaultVariantId} — ý định PROMOTE
            của ATTRIBUTE_SPLIT, người làm = người bấm (I40)
          [v4.3] Service 2 POST /internal/flag-envs/:id/untrack — khi đóng session FLAG_LEVEL
            và ở lưới quét (con trỏ keyset); 200 not-found = không còn gì để gỡ, 404 = lỗi thật
Ghi thẳng: [v4.3] chỉ kill-switch (§7.6): serve + updated_at + version/hash + outbox
Truy vấn: MetricsProvider — Prometheus HTTP API hoặc Datadog API
Khóa:     Lease trên RolloutSession (claimed_by / claimed_until)
          giành bằng FOR UPDATE SKIP LOCKED — chạy được qua mọi pooler (ADR-05)
```

### Quy ước chung cho mọi endpoint [NEW v4]

**Lỗi theo RFC 9457 `application/problem+json`.** v3 để mỗi endpoint tự chọn hình dạng lỗi, nên Portal phải đoán. v4 dùng một kiểu duy nhất, và các mã lỗi nghiệp vụ của validator (§5.3) đi vào trường mở rộng chứ không nhét vào `detail`:

```typescript
interface ProblemDetails {
  /** URI định danh loại lỗi, vd "https://udp.dev/problems/capability-conflict" */
  type: string;
  /** Tóm tắt ngắn, KHÔNG đổi theo từng lần xảy ra — dùng làm khóa i18n */
  title: string;
  status: number;
  /** Chi tiết của đúng lần này */
  detail?: string;
  instance?: string;
  /** Mở rộng của UDP */
  code?: string;                 // MISSING_CAPABILITY | VERSION_MISMATCH | ...
  errors?: FieldError[];         // lỗi Zod theo từng trường
  suggestedAction?: SuggestedAction;
  /** [v4.1] CHỈ với OPTIMISTIC_LOCK: bản mới nhất của resource để hiển thị diff (§8.4) */
  current?: unknown;
  /** [v4.4] Id của tài nguyên ĐANG GIỮ chỗ gây xung đột (vd rollout đang chạy trên cùng flag) */
  resourceId?: string;
  traceId: string;               // luôn có, để đối chiếu với log
}
```

**Danh mục mã lỗi — một nguồn sự thật, ba nơi dẫn xuất [NEW v4].** Trước v4 các giá trị `code` nằm rải ở §5.3, §9 và §12, nên backend và frontend chắc chắn sẽ lệch nhau theo thời gian. v4 đặt chúng vào **một object trong `@udp/shared-types`**, và ba thứ được sinh ra từ đó: union type của backend, danh sách khóa i18n của frontend, và bảng tài liệu này.

```typescript
interface ErrorCodeSpec {
  httpStatus: number;
  /** Client có nên thử lại không — thay vì để client đoán theo status */
  retryable: boolean;
  /**
   * AI sửa được lỗi này. Đây là trường quyết định HÀNH VI UI:
   *   "user"   → hiện nút hành động cụ thể (bật domain, chọn provider, sửa config)
   *   "admin"  → chỉ platform admin thấy chi tiết; người dùng thường thấy thông báo chung
   *   "nobody" → đây là bug: hiện traceId và nút báo lỗi, KHÔNG bảo người dùng "thử lại"
   */
  fixableBy: "user" | "admin" | "nobody";
  /**
   * [v4] Nhan ngắn, ỔN ĐỊNH, tiếng Anh — đi thẳng vào `ProblemDetails.title` và
   * đồng thời là KHÓA i18n của frontend.
   *
   * Vì sao nằm ở đây chứ không ở một map riêng: §9 nói `title` "KHÔNG đổi theo
   * từng lần xảy ra — dùng làm khóa i18n". Nếu để nó ở một bảng thứ hai thì
   * catalog và bảng đó sẽ lệch nhau, đúng thứ mà việc gom về một nguồn sự thật
   * sinh ra để tránh. Chuỗi hiển thị tiếng Việt thuộc về frontend, tra theo khóa này.
   */
  title: string;
  /** Mục nào của thiết kế định nghĩa nó — để tra ngược khi tranh luận hành vi */
  docSection: string;
}
```

| `code` | HTTP | Retry | `fixableBy` | Ý nghĩa | Mục |
| ------ | :--: | :---: | ----------- | ------- | --- |
| `MISSING_CAPABILITY` | 422 | — | `user` | Adapter cần một capability chưa ai cung cấp | §5.3 |
| `MISSING_ANY_OF` | 422 | — | `user` | Cần **một trong** nhóm capability | §5.3 |
| `VERSION_MISMATCH` | 422 | — | `user` | Provider có mặt nhưng sai semver | §5.3 |
| `CONFLICT` | 422 | — | `user` | Hai adapter cùng cung cấp capability độc quyền | §5.3 |
| `AMBIGUOUS_PROVIDER` | 422 | — | `user` | Nhiều provider, cần chọn — kèm `candidates` | §5.3 |
| `RECOMMENDED_MISSING` | 200 | — | `user` | Cảnh báo, **không chặn lưu** | §5.3 |
| `CYCLIC_DEPENDENCY` | 500 | — | `nobody` | Khai báo adapter sai — lỗi lập trình, I13 lẽ ra đã chặn ở CI | §5.3 |
| `CLOUD_MISMATCH` | 422 | — | `user` | **[v4.11, Plan #37]** Tool chỉ chạy trên một cloud (AWS ACK, GCP Config Connector, Azure Service Operator) mà project dùng cloud khác — chặn lúc kiểm/lưu domain và là lý do chặn provisioning; kèm gợi ý `SWITCH_TOOL` sang tool cùng domain của đúng cloud | §5.5 |
| `ORPHAN_RULE` | 422 | — | `user` | Rule hoặc default trỏ tới variant không tồn tại hoặc thuộc flag khác. **[v4]** Trước đây §6.7 dùng mã này để chặn lưu nhưng nó không có trong danh mục, trái I36 | §6.7 |
| `VARIANT_IN_USE` | 409 | ✓ | `user` | Xoá variant còn được rule tham chiếu. **[v4]** Tách khỏi `ORPHAN_RULE`: khác `retryable`, nên khác `suggestedAction` mà Portal hiển thị. Trigger ném SQLSTATE `UDP02` | §6.7 |
| `INSUFFICIENT_PERMISSIONS` | 422 | — | `user` | Preflight thấy thiếu quyền IAM — kèm policy mẫu | §4.2 |
| `QUOTA_EXCEEDED` | 422 | — | `user` | Vượt `resource_quota` của project, **[v4.9]** hoặc một trần CỐ ĐỊNH: 20 SDK key còn sống mỗi environment, 100 segment mỗi project, 4 MiB tổng `conditions` segment mỗi project | §4.4 |
| `METRICS_NOT_AVAILABLE` | 422 | ✓ | `user` | `probe()` không thấy series — app chưa gắn nhãn `ff`. **[v4.4]** Ở S1 là probe pha 1: WORKLOAD chưa có lưu lượng (chưa cài middleware, sai `service_name`/namespace); nhãn `ff` được kiểm ở S3 (pha 2, HOLD chứ không phải mã lỗi) | §6.6, §8.5 |
| `TRACKED_FLAG_LIMIT` | 409 | — | `user` | Environment đã đủ 3 flag đang track | §6.6 |
| `FLAG_RECENTLY_EVALUATED` | 409 | — | `user` | **[v4.9]** Archive flag còn lượt đánh giá trong 7 ngày; chi tiết lấy từ GET stats `archive` (Problem không mang `current`) | §6.7 |
| `SEGMENT_IN_USE` | 409 | ✓ | `user` | **[v4.9]** Xoá segment còn rule dùng; `resourceId` = flag | §2.2, §6.5 |
| `ROLLOUT_IN_PROGRESS` | 409 | ✓ | `user` | Đang có rollout, không cho nâng cấp domain. **[v4.4]** Và: flag/target đã có rollout sống khi tạo rollout thứ hai — kèm `resourceId` của rollout đang giữ chỗ. **[v4.5]** Và: đổi vòng đời hay stickiness của flag còn rollout sống. **[v4.9]** Và: sửa `conditions` của segment mà một rule đang rollout dùng tới | §8.5, §8.6, §6.7 |
| `DUPLICATE_RESOURCE` | 409 | — | `user` | Vi phạm ràng buộc UNIQUE bất kỳ — tên project trùng, key flag trùng, email đã đăng ký. **[v4]** Không gộp vào `CONFLICT` (mã đó dành cho capability độc quyền §5.3, và mang 422) cũng không gộp vào `OPTIMISTIC_LOCK` (cái đó retryable vì refetch rồi gửi lại là xong; ở đây gửi lại y nguyên vẫn trùng) | §2.2 |
| `OPTIMISTIC_LOCK` | 409 | ✓ | `user` | Người khác vừa sửa — hiện diff | §2.2 |
| `CONFIRMATION_REQUIRED` | 428 | — | `user` | **[v4.5]** Bật hay đổi variant mặc định ở production, hoặc đổi vòng đời/stickiness của flag, cần xác nhận hai bước: gõ lại key của flag (`confirmFlagKey`), **[v4.9]** hoặc gõ lại tên project (`confirmProjectName`) với archive hàng loạt. Không retryable — gửi lại y nguyên vẫn 428; Portal mở hộp xác nhận | §8.4 |
| `PRECONDITION_FAILED` | 412 | — | `nobody` | `If-Match` mang version cũ — fencing đã chặn | §7.1, I23 |
| `IDEMPOTENCY_KEY_REUSED` | 422 | — | `nobody` | Cùng key khác body — lỗi lập trình của client | §9 |
| `PROVIDER_UNAVAILABLE` | 503 | ✓ | `admin` | Service phụ thuộc không phản hồi | §7.6 |
| `CLUSTER_UNREACHABLE` | 503 | ✓ | `admin` | `ClusterAccess.probe()` thất bại | §4.6 |
| `EGRESS_BLOCKED` | 422 | — | `user` | Cấu hình trỏ tới địa chỉ nội bộ — chặn bởi egress guard | §12 T11 |

**Hai bất biến giữ cho catalog không phân rã:**

- **I36** — mọi `code` phát ra từ backend phải có trong catalog. Cưỡng chế bằng **type system**: `ProblemDetails.code` là `keyof typeof ERROR_CATALOG`, nên gõ sai không biên dịch được
- **I37** — mọi mã trong catalog phải có thông điệp tiếng Việt ở frontend. Test duyệt catalog và fail nếu thiếu, nên thêm mã mới mà quên dịch là **fail build** chứ không phải hiện chuỗi mã trần cho người dùng cuối

> **Vì sao `fixableBy` quan trọng hơn nó trông có vẻ:** không có nó, UI phải đoán nên hiện gì. Đoán sai theo hướng nào cũng tệ: bảo người dùng "thử lại" trước một bug thì họ thử mãi; hiện chi tiết lỗi hạ tầng cho người dùng thường thì vừa vô ích vừa rò thông tin. Trường này biến quyết định đó thành dữ liệu.

**Idempotency-Key.** Mọi `POST` **tạo tài nguyên tốn tiền hoặc không đảo ngược được** đều nhận header `Idempotency-Key` (UUID do client sinh):

| Endpoint | Vì sao cần |
| -------- | ---------- |
| `POST /projects/:id/provision` | Bấm hai lần tạo hai cluster trên tài khoản BYOC của developer |
| `POST /projects/:id/rollouts` | Hai session cùng nhắm một target |
| `POST /projects/:id/domains/:type/upgrade` | Hai lần `helm upgrade` chồng nhau |
| `POST /projects/:id/members` | Gửi hai lời mời |

> **[v4.9] `POST …/environments/:envId/keys` cố ý KHÔNG nhận `Idempotency-Key`.** Response của nó mang plaintext SDK key, và cơ chế idempotency lưu NGUYÊN response vào `idempotency_keys` trong 24 giờ — tức là ghi thẳng vào database đúng thứ đã hứa không bao giờ nằm trong database (§2.2 `SdkKey.key_hash`). Bấm hai lần tạo hai khoá, và đó là đánh đổi được chọn: một khoá thừa thì thu hồi được, còn plaintext đã lưu thì không thu lại được.

Ngữ nghĩa: key được lưu cùng `(project_id, user_id, endpoint, hash(body))` trong **24 giờ** — `user_id` nằm trong khoá vì `Idempotency-Key` do client tự sinh, nên hai thành viên cùng project vô tình trùng UUID sẽ khiến người thứ hai nhận response của người thứ nhất và tưởng thao tác của mình đã chạy. Gọi lại với **cùng key và cùng body** trả về **đúng response cũ** kèm `Idempotency-Replayed: true`, chứ không phải 409 — người dùng bấm hai lần do mạng chậm không đáng bị báo lỗi. Cùng key nhưng **khác body** trả `422`, vì đó là lỗi lập trình của client. Unique partial index ở tầng database (§2) là lớp chặn thứ hai, phòng khi key hết hạn hoặc client quên gửi.

> Header này khác với `idempotencyKey` truyền xuống Cloud Adapter (§4.1): cái sau là khóa **nghiệp vụ** dùng để `lookup()` tài nguyên đã tạo trên cloud và sống suốt vòng đời tài nguyên, cái này là khóa **giao thức HTTP** sống 24 giờ. Đặt trùng tên trong code là một cái bẫy nên §3.1 gọi chúng là `httpIdempotencyKey` và `resourceIdempotencyKey`.

### Response Types quan trọng

```typescript
interface RolloutDetailResponse {
  id: string;
  projectId: string;
  environment: { id: string; name: string; isProduction: boolean };
  scope: "FLAG_LEVEL" | "SERVICE_LEVEL";
  controlMode: "udp-driven" | "tool-driven";
  strategy: "CANARY" | "ATTRIBUTE_SPLIT" | "BLUE_GREEN";
  status: "PENDING" | "IN_PROGRESS" | "PAUSED" | "DONE" | "FAILED";
  currentTrafficPercentage: number;
  /** [v4] Mốc rollback. FLAG_LEVEL rollback về ĐÂY, không về 0 */
  baselinePercentage: number | null;  // [v4.4] luôn có với rollout tạo qua S1; null chỉ ở hàng cũ
  flag?: { id: string; key: string; targetVariant: string; targetingRuleId: string };
  /** [v4.4] service_name mà mọi truy vấn §7.4 lọc — FLAG_LEVEL cũng bắt buộc */
  workloadName: string | null;
  versionNew?: string;
  versionOld?: string;
  thresholds: {
    errorRate: number;
    /** [v4] Ngưỡng tương đối so với baseline — lọc nền lỗi sẵn có */
    relativeErrorRate?: number;
    latencyP99Ms: number;
    /** [v4] Số lỗi tối thiểu; ở 100 request độ phân giải error rate là 1% */
    minErrors: number;
    maxConsecutiveBreaches: number;
  };
  stepPercent: number;
  /** Thời gian tối thiểu ở một bậc TRƯỚC khi promote */
  stepIntervalSeconds: number;
  /** [v4] Nhịp phân tích metrics, ĐỘC LẬP với dwell ở trên. Đây là thứ quyết định MTTD */
  analysisIntervalSeconds: number;
  warmUpRequests: number;
  metricWindowSeconds: number;
  maxDurationSeconds: number;
  failReason?: "AUTO_ROLLBACK" | "MANUAL" | "EXPIRED" | "DEPENDENCY_DOWN";
  /** Trạng thái vòng lặp gần nhất — để UI giải thích vì sao đang đứng yên */
  lastDecision?: {
    decision: "PROMOTE" | "HOLD" | "ROLLBACK";
    reason: string; // "Mới 34/100 request" | "errorRate 0.08 > 0.05, lần 2/2"
    /** [v4] Đếm số lần vượt ngưỡng liên tiếp — UI hiện "2/2, sắp rollback" */
    breachStreak?: number;
    /** [v4.2] Lần đo này có vượt ngưỡng không; và mốc của lần vượt được đếm gần nhất (§7.5) */
    breach?: boolean;
    breachAt?: string | null;
    /** ISO — Service 1 chuyển từ epoch ms của cột `last_decision.at` */
    at: string;
  };
  latestMetricSnapshot?: {
    canary: { errorRate: number; latencyP99Ms?: number; requestCount: number; errorCount: number; hasData: boolean };
    /** [v4] Không có nhánh đối chứng thì con số của canary không nói lên điều gì — `hasData = false`, các số là 0 */
    baseline: { errorRate: number; requestCount: number; errorCount: number; hasData: boolean };
    /** [v4] Kết quả kiểm định hai tỉ lệ, one-sided α = 0.05 */
    zScore: number | null;           // [v4.4] null = không kiểm định được (thiếu nhánh đối chứng)
    /** Truy vấn thật đã chạy — người dùng phải kiểm chứng được quyết định của hệ thống. [v4.2] MẢNG: ba truy vấn cho canary (request, lỗi, p99), hai cho baseline */
    queries: { canary: string[]; baseline: string[] };
    windowSeconds: number;
    /** ISO — Service 1 chuyển từ epoch ms; Service 3 lưu số */
    at: string;
  };
  /** Intent do người dùng ghi nhưng controller chưa xử lý xong */
  pendingIntent?: { id: string; action: string; at: string; byUser: string };  // [v4.4] chỉ khi rollout còn sống
  events: RolloutEvent[];
  createdAt: string;
  updatedAt: string;
}

/** Trả về từ POST /domains/validate — FE dùng để hiện lỗi kèm nút khắc phục */
interface DomainValidationResponse {
  valid: boolean;
  errors: {
    code:
      | "MISSING_CAPABILITY" | "MISSING_ANY_OF" | "CONFLICT"
      | "VERSION_MISMATCH"                       // [v4] provider có capability nhưng sai semver
      | "AMBIGUOUS_PROVIDER" | "CYCLIC_DEPENDENCY";
    domainType: string;
    toolId: string;
    capabilityId?: string;
    message: string;
    hint?: string;
    /** [v4] AMBIGUOUS_PROVIDER: các provider để người dùng chọn, lưu vào CapabilityPreference */
    candidates?: { domainType: string; toolId: string; version: string }[];
    suggestedAction?: {
      type: "ENABLE_DOMAIN" | "SWITCH_TOOL" | "CHOOSE_PROVIDER";
      domainType: string;
      toolId?: string;
      capabilityId?: string;
    };
  }[];
  /** Thiếu recommends chỉ cảnh báo, không chặn lưu */
  warnings: { code: "RECOMMENDED_MISSING"; domainType: string; toolId: string; capabilityId: string }[];
  /** [v4] Consumer sẽ được gọi onDependencyChanged nếu áp cấu hình này — UI cảnh báo trước */
  rebindPlan: { capabilityId: string; from: string; to: string; consumers: string[] }[];
  deployOrder: { tier: number; adapters: string[] }[];
}

/**
 * GET /sdk/config — payload SDK nhận được.
 * CHỈ cấp cho SERVER key. CLIENT key không bao giờ chạm endpoint này (ADR-03):
 * không còn khái niệm "payload đã redact" như v3.
 */
interface SdkConfigResponse {
  configVersion: number;  // = ETag, con trỏ đọc của change feed (ADR-05)
  /**
   * [v4] Checksum NỘI DUNG — `config_version` chỉ là số đếm.
   *
   * [v4.1] Định nghĩa chính xác, vì I15c đòi Service 2 và SDK cho ra CÙNG TỪNG BIT:
   *
   *     configHash = sha256(canonicalJson({ flags, segments, trackedFlags }))
   *
   * `canonicalJson` [v4.1] là một phần của hợp đồng, vì SDK ở ngôn ngữ khác phải
   * dựng lại đúng nó: khoá object sắp theo mã đơn vị UTF-16 (không `localeCompare`),
   * chuỗi chuẩn hoá NFC, số tuần tự theo RFC 8785 (JCS) — tức thuật toán Number→String
   * của ECMAScript. NaN, Infinity và bigint bị từ chối.
   *
   * Tức là băm CHÍNH payload này (sau khi chuẩn hoá theo luật ngay dưới interface), trừ ba trường — không phải băm một "snapshot nội
   * bộ" nào khác. SDK chỉ có thứ nó nhận trên dây; bắt nó dựng lại một hình dạng
   * khác rồi mong hai bên khớp là mong may mắn. Băm đúng thứ đã gửi thì khớp bằng
   * cấu trúc.
   *
   * Vì sao loại đúng ba trường: `configVersion` và `configHash` tự tham chiếu; còn
   * `environment` (tên) do Service 1 sở hữu, mà S1 KHÔNG có quyền ghi `config_hash`
   * (§1.2 cấp `UPDATE` mọi cột TRỪ `config_version` và `config_hash`). Để tên env
   * vào hash là tạo ra một trường mà một writer đổi được nhưng không cập nhật được
   * checksum — lệch vĩnh viễn, và không writer nào sửa được.
   */
  configHash: string;
  environment: string;
  /** [v4] Flag đang có rollout: SDK gắn nhãn ff cho đúng những flag này (§6.6) */
  trackedFlags: string[];
  flags: {
    key: string;
    type: "BOOLEAN" | "STRING" | "NUMBER" | "JSON";
    /** [v4] Flag ARCHIVED vẫn có mặt dưới dạng tombstone để SDK trả DISABLED, không phải FLAG_NOT_FOUND */
    archived?: true;
    isEnabled: boolean;
    stickinessAttribute: string;
    variants: Record<string, unknown>;
    defaultVariantKey: string;
    rules: {
      id: string;
      /** [v4] AI KHỚP. Bỏ "PERCENTAGE": phần trăm giờ nằm ở `serve`, không phải ở điều kiện khớp */
      type: "ALL" | "USER_BASED" | "ATTRIBUTE_BASED" | "SEGMENT";
      condition: unknown;
      /**
       * [v4] PHỤC VỤ GÌ — tách khỏi "ai khớp".
       * v3 chỉ có `variantKey` nên không biểu diễn được "10% người dùng ở VN",
       * và chia 3 variant bằng chuỗi rule cho ra 33/22/45 thay vì 33/33/34.
       * Đây cũng là trường mà C1 ramp: rollout FLAG_LEVEL đổi `weights`.
       *
       * [v4.1] `weights` là MẢNG, không phải `Record`. Thứ tự mang NGỮ NGHĨA:
       * evaluator cộng dồn theo thứ tự để chia bucket, nên `[{A,10000},{B,90000}]`
       * và `[{B,90000},{A,10000}]` gán mọi người dùng sang hai variant khác nhau.
       * `Record` không mang được thứ tự đó; khóa dạng số còn bị mọi engine JS sắp
       * lại theo số bất kể thứ tự chèn; và `canonicalJson` sắp khóa object. Ba thứ
       * đó cộng lại làm hai cấu hình KHÁC hành vi ra CÙNG `config_hash` — đúng chỗ
       * I15a sinh ra để bắt.
       */
      serve:
        | { kind: "variant"; variantKey: string }
        | { kind: "distribution"; weights: { variantKey: string; weight: number }[] };
                                                    // tổng weight = 100000
      bucketSalt: string;
      priority: number;
    }[];
  }[];
  /** [v4.6] hình chốt §2.2; `userIds` sắp theo mã đơn vị UTF-16 */
  segments: { id: string; all: unknown[]; userIds: string[] }[];
}

/**
 * [v4.1] Luật CHUẨN HOÁ trước khi băm `configHash` — SDK ở ngôn ngữ khác phải làm
 * đúng như vậy, nên chúng là một phần của hợp đồng:
 *   - `flags` sắp theo `key`; `rules` trong mỗi flag sắp theo `(priority, id)`;
 *     `segments` sắp theo `id`; `trackedFlags` sắp tăng dần.
 *   - So chuỗi theo mã đơn vị UTF-16 (không `localeCompare`), rồi mới `canonicalJson`.
 *   - `weights` KHÔNG sắp lại lúc băm — thứ tự đã được ép ở tầng ghi (§6.4) và mang
 *     ngữ nghĩa.
 */

/** [v4.1] GET /sdk/stream — `event: snapshot`: `id` = configVersion, `data` = body của /sdk/config */
type SdkStreamSnapshotEvent = SdkConfigResponse;

/** [v4.1] GET /sdk/stream — `event: flag_changed`; luật dùng ở §6.3 và §6.8 */
interface SdkStreamDeltaEvent {
  fromVersion: number;   // stream PHẢI đang ở đây, nếu không server gửi snapshot
  toVersion: number;     // = id của event
  configHash: string;    // hash TẠI toVersion — áp xong phải khớp (I15c)
  changes: (             // [v4.9] rỗng khi sdkkey.revoked; kind lạ ⇒ RESYNC
    | { configVersion: number; kind: "flag"; flag: SdkConfigResponse["flags"][number] }
    /** [v4.6] flag VẮNG khỏi snapshot (DRAFT) — áp = xoá entry cùng key nếu có */
    | { configVersion: number; kind: "flagAbsent"; key: string }
    /** [v4.3] thay CẢ tập, đã sắp — từ outbox rollout.tracked / rollout.untracked */
    | { configVersion: number; kind: "trackedFlags"; trackedFlags: string[] }
    /** [v4.9] segment tạo hoặc sửa — áp = thay segment cùng id (outbox segment.updated) */
    | { configVersion: number; kind: "segment"; segment: SdkConfigResponse["segments"][number] }
    /** [v4.9] segment đã bị xoá — áp = bỏ segment cùng id */
    | { configVersion: number; kind: "segmentAbsent"; id: string }
  )[];
}

/**
 * POST /ofrep/v1/evaluate/flags — payload CLIENT key nhận được [NEW v4].
 * Không có `rules`, không có `condition`, không có `bucketSalt`: chỉ kết quả đã đánh giá.
 * Hình dạng theo chuẩn OFREP của OpenFeature nên client dùng được provider có sẵn.
 */
interface OfrepBulkEvaluateResponse {
  /** [v4.6] theo openapi OFREP: thành công HOẶC lỗi của từng flag */
  flags: (
    | {
        key: string;
        /** enum ĐÓNG của OFREP — DEFAULT của lõi lên dây là STATIC */
        reason: "STATIC" | "TARGETING_MATCH" | "SPLIT" | "DISABLED" | "UNKNOWN";
        value?: unknown;          // vắng = codeDefaultFlag (DISABLED)
        variant?: string;
        metadata?: { archived?: true };   // KHÔNG envId, KHÔNG ruleId (I11)
      }
    | { key: string; errorCode: "GENERAL"; errorDetails?: string }
  )[];
  metadata?: { configVersion: number };
}
```

---

## 10. Frontend Design

### 10.1 Tech Stack Frontend

| Layer         | Công nghệ                | Lý do                                         |
| ------------- | ------------------------ | --------------------------------------------- |
| Framework     | React 18 + TypeScript    | Type-safe, share types với BE                 |
| Router        | TanStack Router          | Type-safe 100%, file-based, beforeLoad guard  |
| Server State  | TanStack Query v5        | Polling tự dừng, staleTime tuning, cache      |
| Client State  | Zustand                  | Singleton store, không cần Provider           |
| UI            | shadcn/ui + Tailwind CSS | No vendor lock-in, full control               |
| Form          | React Hook Form + Zod    | Share Zod schema với BE                       |
| HTTP          | Axios                    | Interceptor refresh token + CSRF              |
| Drag and Drop | dnd-kit                  | Flag rule reorder — lightweight, accessible   |
| Toast         | sonner                   | Tích hợp tốt nhất với shadcn/ui               |
| Date          | date-fns                 | Relative time: "2 giờ trước"                  |
| Build         | Vite                     | Dev server nhanh, proxy config cho CORS local |

### 10.2 Folder Structure

```
udp-portal/
├── src/
│   ├── routes/
│   │   ├── __root.tsx                    ← Root: QueryClientProvider, Toaster, useAuthInit
│   │   ├── login.tsx
│   │   ├── register.tsx
│   │   ├── app/
│   │   │   ├── _layout.tsx               ← AppShell (sidebar + topbar) — guard: USER
│   │   │   └── projects/
│   │   │       ├── index.tsx             → /app/projects
│   │   │       ├── new.tsx               → /app/projects/new wizard
│   │   │       └── $projectId/
│   │   │           ├── _layout.tsx       ← Project shell (header + tabs)
│   │   │           ├── index.tsx         → /app/projects/:id overview
│   │   │           ├── domains.tsx       → /app/projects/:id/domains
│   │   │           ├── flags/
│   │   │           │   ├── index.tsx     → /app/projects/:id/flags
│   │   │           │   └── $flagId.tsx
│   │   │           └── rollouts/
│   │   │               ├── index.tsx     → /app/projects/:id/rollouts
│   │   │               └── $rolloutId.tsx
│   │   └── admin/
│   │       ├── _layout.tsx               ← Admin shell — guard: PLATFORM_ADMIN
│   │       ├── users.tsx
│   │       ├── projects.tsx
│   │       ├── credentials.tsx
│   │       └── system.tsx
│   │
│   ├── features/
│   │   ├── auth/
│   │   │   ├── components/               ← LoginForm, RegisterForm
│   │   │   ├── hooks/                    ← useAuthInit, useLogin, useRegister
│   │   │   ├── stores/authStore.ts       ← Zustand: user, isAuthenticated, isInitializing
│   │   │   ├── api/auth.api.ts
│   │   │   └── types.ts
│   │   ├── project/
│   │   │   ├── components/
│   │   │   │   ├── wizard/               ← ProjectWizard, WizardStepper, steps/
│   │   │   │   └── dashboard/            ← ProjectHeader, ProjectTabs, overview/
│   │   │   ├── hooks/
│   │   │   │   ├── useProjects.ts
│   │   │   │   ├── useProject.ts         ← polling auto-stop when ACTIVE
│   │   │   │   └── useResumeDraftProject.ts
│   │   │   ├── stores/wizardStore.ts     ← Zustand: multi-step draft — NO persist middleware
│   │   │   ├── api/project.api.ts
│   │   │   └── types.ts
│   │   ├── domain-config/
│   │   │   ├── hooks/                    ← useDomainConfigs, useDomainSave
│   │   │   ├── api/domain.api.ts
│   │   │   └── types.ts
│   │   ├── feature-flag/
│   │   │   ├── components/               ← FlagList, FlagDetail, RuleList, RuleCard
│   │   │   ├── hooks/                    ← useFlags, useFlag, useFlagRules
│   │   │   ├── api/flag.api.ts
│   │   │   └── types.ts
│   │   ├── rollout/
│   │   │   ├── components/               ← RolloutList, RolloutDetail, strategies/
│   │   │   ├── hooks/
│   │   │   │   ├── useRollout.ts         ← polling by status
│   │   │   │   └── useGlobalRolloutWatcher.ts
│   │   │   ├── api/rollout.api.ts
│   │   │   └── types.ts
│   │   └── admin/
│   │       ├── components/
│   │       ├── hooks/
│   │       ├── api/admin.api.ts
│   │       └── types.ts
│   │
│   ├── components/
│   │   ├── ui/                           ← shadcn/ui generated components
│   │   ├── layout/                       ← Sidebar, Topbar, PageHeader
│   │   ├── common/
│   │   │   ├── StatusBadge.tsx
│   │   │   ├── LoadingSpinner.tsx
│   │   │   ├── EmptyState.tsx
│   │   │   ├── ConfirmDialog.tsx
│   │   │   ├── CopyButton.tsx
│   │   │   └── RelativeTime.tsx
│   │   └── domain-config/               ← Shared between Wizard Step3 and Domain Config Page
│   │       ├── DomainConfigPanel.tsx
│   │       ├── DomainRow.tsx
│   │       ├── DomainInlineConfig.tsx
│   │       ├── DomainDependencyWarning.tsx
│   │       ├── ToolSwitchConfirmDialog.tsx
│   │       └── tool-forms/
│   │           ├── CicdGithubForm.tsx
│   │           ├── CicdGitlabForm.tsx
│   │           ├── MonitoringPrometheusForm.tsx
│   │           ├── MonitoringDatadogForm.tsx
│   │           └── ...
│   │
│   ├── lib/
│   │   ├── api-client.ts                ← Axios instance, token refresh interceptor, CSRF
│   │   ├── query-client.ts              ← React Query global config
│   │   └── utils.ts                     ← extractErrorMessage, getCookie
│   │
│   └── types/
│       └── api.types.ts                 ← Shared response types
│
├── .env.development
├── .env.production
├── vite.config.ts
└── package.json
```

### 10.3 Routing và Route Guard

**URL structure:**

```
/                              → [v4.12, Plan #59/#60, D-P52] trang giới thiệu cho khách (dựng sẵn lúc build);
                                 người đã đăng nhập ⇒ /app/home
/login
/register                      → [v4.12, D-P53] ô đồng ý Điều khoản bắt buộc
/forgot-password               → [v4.12, Plan #60, D-P53] chỉ hiện link khi máy chủ cấu hình SMTP
/reset-password#<token>        → [v4.12, Plan #60, D-P53] token ở fragment, như lời mời
/terms, /privacy               → [v4.12, Plan #60, D-P53] công khai
/llms.txt, /index.md           → [v4.12, Plan #60, D-P52] tệp tĩnh sinh lúc build, cho agent đọc
/invite#<token>                → [v4.11, Plan #55] nhận lời mời — NGOÀI /app, token ở fragment
/app/teams                     → [v4.11, Plan #55] nhóm của tôi
/app/teams/:teamId             → [v4.11, Plan #55] thành viên, lời mời, project được cấp, cài đặt nhóm
/app/projects                  → Project list
/app/projects/new              → Creation wizard
/app/projects/:id              → Dashboard overview tab
/app/projects/:id/domains      → Domain Config tab
/app/projects/:id/flags        → Feature Flag tab
/app/projects/:id/flags/:flagId
/app/projects/:id/rollouts     → Rollout tab
/app/projects/:id/rollouts/:rolloutId
/admin/users
/admin/projects
/admin/credentials
/admin/system
```

**Route Guard — đọc thẳng Zustand store, không qua router context:**

```typescript
// CORRECT — always reads the latest state, avoids stale context bug
// routes/app/_layout.tsx
export const Route = createFileRoute("/app/_layout")({
  beforeLoad: () => {
    const { isAuthenticated, isInitializing } = useAuthStore.getState();
    if (isInitializing) return; // Root component renders spinner — do nothing yet
    if (!isAuthenticated) {
      throw redirect({
        to: "/login",
        search: { redirectTo: location.pathname },
      });
    }
  },
});

// routes/admin/_layout.tsx
export const Route = createFileRoute("/admin/_layout")({
  beforeLoad: () => {
    const { isAuthenticated, user } = useAuthStore.getState();
    if (!isAuthenticated) throw redirect({ to: "/login" });
    // v3: platform_role tach khoi ProjectMember.project_role (xem 2.2)
    if (user?.platformRole !== "PLATFORM_ADMIN")
      throw redirect({ to: "/app/projects" });
  },
});
```

**Root component — loading gate:**

```typescript
// routes/__root.tsx
function RootComponent() {
  const { isInitializing } = useAuthStore()
  useAuthInit()  // calls GET /auth/me once on mount

  // Block ALL rendering until auth state is known
  // This prevents beforeLoad from running with stale state
  if (isInitializing) return <FullPageSpinner />

  return (
    <>
      <Outlet />
      <Toaster />
    </>
  )
}
```

### 10.4 Auth Flow

**authStore (Zustand):**

```typescript
interface AuthState {
  user: {
    id: string;
    name: string;
    email: string;
    role: "USER" | "ADMIN";
  } | null;
  isInitializing: boolean;
  isAuthenticated: boolean;
  setUser: (user: AuthState["user"]) => void;
  clearUser: () => void;
  setInitializing: (v: boolean) => void;
}
// NO persist middleware — never store user data or tokens in localStorage
```

**useAuthInit hook:**

```typescript
function useAuthInit() {
  const { setUser, clearUser, setInitializing } = useAuthStore();

  useEffect(() => {
    setInitializing(true);
    api
      .get("/auth/me")
      .then((res) => setUser(res.data))
      .catch(() => clearUser())
      .finally(() => setInitializing(false));
  }, []);
}
```

**Token refresh (Axios interceptor):**

```typescript
let isRefreshing = false;
let queue: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const original = error.config as AxiosRequestConfig & { _retry?: boolean };

    if (error.response?.status === 401 && !original._retry) {
      if (isRefreshing) {
        return new Promise((resolve, reject) =>
          queue.push({ resolve, reject }),
        ).then(() => api(original));
      }

      original._retry = true;
      isRefreshing = true;

      try {
        await api.post("/auth/refresh");
        queue.forEach(({ resolve }) => resolve());
        queue = [];
        return api(original);
      } catch {
        queue.forEach(({ reject }) => reject(error));
        queue = [];
        useAuthStore.getState().clearUser();
        queryClient.clear(); // clear all React Query cache on logout
        window.location.href = "/login";
      } finally {
        isRefreshing = false;
      }
    }

    return Promise.reject(error);
  },
);
```

**CSRF Protection:**

```typescript
// BE dat BA cookie khi dang nhap. Ten co tien to `udp_` — cookie dung chung
// namespace theo domain, nen `access_token` / `csrf_token` tran la hai ten de
// dung hang nhat khi UDP dung canh mot ung dung khac tren cung subdomain.
// 1. udp_access  — httpOnly, JS khong doc duoc
// 2. udp_refresh — httpOnly, chi gui toi /auth/refresh
// 3. udp_csrf    — KHONG httpOnly, JS doc roi gui lai o header X-CSRF-Token

api.interceptors.request.use((config) => {
  config.headers["X-Request-ID"] = crypto.randomUUID();
  const csrfToken = getCookie("udp_csrf");
  if (csrfToken) config.headers["X-CSRF-Token"] = csrfToken;
  return config;
});
// BE middleware verifies X-CSRF-Token for all POST PUT PATCH DELETE requests
```

### 10.5 Project Creation Wizard

**wizardStore:**

```typescript
interface WizardState {
  name: string;
  creationMode: "CREATE_NEW" | "IMPORT_EXISTING";
  repoUrl: string | null;
  languageRuntime: string;
  cloudProvider: "AWS" | "GCP" | "AZURE" | null;
  credentialMode: "BYOC" | "MANAGED";
  credentialPayload: Record<string, string>; // plaintext — never persist
  credentialValidated: boolean;
  domains: DomainDraft[];
  currentStep: 1 | 2 | 3 | 4 | 5;
  projectId: string | null;
  setStep1: (data: Step1Data) => void;
  setStep2Cloud: (data: Step2CloudData) => void;
  setDomainEnabled: (domain: DomainType, enabled: boolean) => void;
  setDomainTool: (domain: DomainType, tool: string) => void;
  setDomainToolConfig: (
    domain: DomainType,
    config: Record<string, unknown>,
  ) => void;
  setCredentialValidated: (v: boolean) => void;
  setProjectId: (id: string) => void;
  goToStep: (step: 1 | 2 | 3 | 4 | 5) => void;
  reset: () => void;
}
// NO persist middleware — credentialPayload contains secrets
```

**API calls theo từng step:**

```
Step 1 done → Next:
  POST /projects {name, mode, runtime}
  → receive projectId → store in wizardStore

Step 2 done → Validate (BYOC only):
  PUT /projects/:id/cloud {provider, credentialMode, payload}
  POST /projects/:id/cloud/validate
  → {valid: true/false, reason?: string}
  → credentialValidated = true → allow Next

Step 2 done → Next (MANAGED):
  PUT /projects/:id/cloud {provider, credentialMode: MANAGED}
  → no validation needed

Step 3 done → Next:
  PUT /projects/:id/domains {domains: array}

Step 4 (Preview) → Provision:
  POST /projects/:id/provision → 202

Step 5 (Provisioning):
  poll GET /projects/:id every 5s
  ACTIVE → redirect /app/projects/:id
  ERROR → show failed domains + Retry button
```

**Resume draft project:**

```typescript
function determineResumeStep(project: Project): 1 | 2 | 3 | 4 {
  if (!project.cloudCredential) return 2;
  if (!project.domainConfigs?.length) return 3;
  return 4; // Preview
}
// Show banner on /app/projects if DRAFT project exists:
// "You have an incomplete project setup. Continue?"
```

### 10.6 Project Dashboard

```mermaid
graph TD
    HEADER["ProjectHeader\nProject name + Status badge + Cloud badge + Back button"]
    TABS["ProjectTabs\nOverview | Domains | Flags | Rollouts\nURL-synced tab navigation"]
    OVERVIEW["Overview Tab\n\nClusterInfoCard\nclusterId apiEndpoint region — from Project.metadata\n\nLatestDeploymentCard\ncommit SHA + image tag + triggered by + duration\nstaleTime 30s + refetchOnWindowFocus true\n\nDomainHealthGrid\ndomain_status per domain — ACTIVE WARNING ERROR\n\nQuick stats\nActive Flags count + Ongoing Rollout percentage"]
    DOMAINS["Domains Tab\nDomainConfigPanel component shared with Wizard Step3\nSee section 10.7"]
    FLAGS["Flags Tab\nFlagPage 2-panel layout\nSee section 10.8"]
    ROLLOUTS["Rollouts Tab\nRolloutPage 2-panel layout\nSee section 10.9"]
    PROVISION_BANNER["ProvisioningBanner\nShown when Project.status = PROVISIONING\nShows domain-by-domain progress\nPolls every 5s — stops when ACTIVE"]
    ERROR_BANNER["ErrorBanner\nShown when Project.status = ERROR\nor any domain_status = ERROR"]

    HEADER --> TABS
    TABS --> OVERVIEW
    TABS --> DOMAINS
    TABS --> FLAGS
    TABS --> ROLLOUTS
    OVERVIEW --> PROVISION_BANNER
    OVERVIEW --> ERROR_BANNER
```

**useProject hook:**

```typescript
function useProject(projectId: string) {
  return useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.get(`/projects/${projectId}`),
    // Only poll when provisioning — auto-stop when done
    refetchInterval: (data) =>
      data?.status === "PROVISIONING" ? 5_000 : false,
    refetchOnWindowFocus: (query) => query.state.data?.status !== "ACTIVE",
  });
}
```

**staleTime tuning per data type:**

```typescript
staleTime: 60_000; // domain configs — rarely change
staleTime: 10_000; // feature flags — change more often
staleTime: 30_000; // latest deployment — refetchOnWindowFocus: true
staleTime: 0; // active rollout — always fresh
```

> **[v4.11, Plan #53] Tổng quan như đã dựng.** Đầu trang là `PageHead` (tên, trạng thái, vai) với ba chỉ số
> nhanh: flag đang bật ở env đang chọn, rollout đang chạy, thành viên. Hàng thẻ: **Cloud** (provider, vùng,
> mode, cách xác thực, lần kiểm; "Đổi cloud" tới Cài đặt → Cloud cho OWNER, "Xem cấu hình cloud" cho
> MAINTAINER — Cloud badge của sơ đồ trên, trước đây nằm ở tab thứ năm của Cài đặt), **Cluster**, **Deploy
> gần nhất**. Dưới đó: **DomainHealthGrid** (mỗi ô một domain đang bật: tên, tool, trạng thái bằng icon và
> chữ, drift; ô lỗi đứng trước; bấm tới `/domains/:type`), **sơ đồ thu nhỏ** cloud ⊃ cluster ⊃ environment
> (số workload) dẫn sang trang Kiến trúc, rồi environment và rollout gần đây. Thẻ Cloud, lưới và sơ đồ thu
> nhỏ đọc CÙNG `GET /architecture` với trang Kiến trúc: một nguồn, không hai. Hai phân hệ mới cạnh Tổng
> quan: **Kiến trúc** (`/architecture?tool=`) — khung lồng nhau cloud ⊃ mạng ⊃ cluster ⊃ (công cụ cấp cluster
> theo bậc deploy) và (mỗi environment ⊃ workload và công cụ cấp namespace), cạnh là lớp SVG vẽ SAU layout,
> panel kể quan hệ bằng chữ, dưới 860px cạnh ẩn; **Giám sát** (`/monitoring?range=`) — mỗi workload ba biểu
> đồ nhỏ (request, lỗi, p99), lượt đánh giá flag, sức khoẻ domain, DORA, chi phí theo ngày (MAINTAINER), lối
> sang công cụ giám sát. Ngoài project: **Trang chủ** `/app/home` là nơi `/app` và đăng nhập dẫn tới.

> **[v4.11, Plan #57, D-P50] Kiến trúc có hai góc nhìn.** Bộ chọn trên đầu trang: **Tổng quan hệ thống**
> (mặc định) và **Hạ tầng & công cụ** (sơ đồ lồng nhau ở trên, nguyên vẹn, `?view=infra`). Tổng quan là sơ đồ C4
> container với bố cục CỐ ĐỊNH theo vai trò của domain: dải **Giao hàng** trên (mã nguồn → CI/CD → Container và
> Artifact Registry → GitOps → Progressive Delivery), **Người dùng cuối** và **Lưu lượng** (Ingress, Service Mesh)
> bên trái, **Environment** ở giữa (mỗi env một khung, workload với sự kiện deploy cuối, bấm tới trang Deploy),
> **Dữ liệu** (Database Operators, Secrets) bên phải, dải **Quan sát** (Monitoring, Logging, Tracing) dưới,
> **Quản trị** (Policy, Security Scanning, Cost, IaC) phải dưới — mười sáu domain đều có chỗ. Cạnh là VAI TRÒ suy từ
> domain đang bật (HTTPS, định tuyến, mTLS, SQL, bí mật, đẩy image, tag mới, sync, canary, metrics/logs/traces),
> không phải lưu lượng đo được, và chú giải nói vậy; domain chưa bật không có thẻ, cạnh nối qua nó tới mắt kế tiếp.
> Nét liền là yêu cầu và dữ liệu, nét đứt là giao hàng, điều khiển, telemetry; nhãn nằm trên lớp riêng PHÍA TRÊN
> thẻ. Sức khoẻ trên thẻ bằng CÙNG `toolHealth` (biểu tượng + chữ + viền đỏ/cam); bấm thẻ mở panel công cụ. Bốn con
> số đầu góc: công cụ theo sức khoẻ, workload trên bao nhiêu env, **deploy 14 ngày** (cột theo ngày từ
> `architecture.deploys`), **RED của production** (p99, tỉ lệ lỗi, request/s của env production đầu tiên, 6 giờ,
> từ `/metrics/red`; chưa có nguồn metrics thì nói vậy và dẫn tới trang Domain). Nút **Xem dạng bảng** thay sơ đồ
> bằng hai bảng (thành phần; kết nối); dưới 860px sơ đồ xếp một cột và lớp cạnh ẩn.

### 10.7 Domain Config UI

```mermaid
flowchart TD
    PAGE["DomainConfigPage\nFetches domains via GET /projects/:id/domains\nManages draftDomains local state\nTracks isDirty = not deep-equal serverDomains"]

    SAVE["Save Changes button\nDisabled when no changes isDirty = false\nDisabled when any domain is DEPLOYING or TEARINGDOWN\nShows asterisk when dirty"]

    GROUPS["Domain Groups\nCORE: CICD + Infrastructure always shown first\nOBSERVABILITY: Monitoring + Logging\nSECURITY AND INFRA: Security + Secrets + Service Mesh + Database"]

    ROW["DomainRow per domain\nToggle switch — enable or disable\nTool dropdown — select tool\nStatus badge — ACTIVE DEPLOYING ERROR\nEdit config button — expand inline form"]

    INLINE["DomainInlineConfig — expand in place\nNo modal or drawer — keeps context visible\nTool-specific form rendered from CONFIG_FORM_MAP\nApply button — updates draftDomains only\nCancel button — discard local changes"]

    WARNING["DomainDependencyWarning\nShown when Progressive Delivery enabled but Monitoring disabled\nShown when Service Mesh enabled but Monitoring disabled\nNon-blocking — warn but do not prevent save"]

    CONFIRM["ToolSwitchConfirmDialog\nShown when changing tool on ACTIVE domain\nDescribes exact impact: teardown old deploy new estimated downtime\nRequires explicit confirmation"]

    UNSAVED["Unsaved changes guard\nuseBlocker from TanStack Router\nShown when navigating away with isDirty = true\nOptions: Stay or Leave and discard"]

    PAGE --> SAVE
    PAGE --> GROUPS
    GROUPS --> ROW
    ROW --> INLINE
    ROW --> CONFIRM
    PAGE --> WARNING
    PAGE --> UNSAVED
```

**CONFIG_FORM_MAP — shared between Wizard and Domain Config Page:**

```typescript
const CONFIG_FORM_MAP = {
  CICD: {
    "github-actions": CicdGithubForm,
    "gitlab-ci": CicdGitlabForm,
  },
  MONITORING: {
    "prometheus-grafana": MonitoringPrometheusForm,
    datadog: MonitoringDatadogForm,
  },
  LOGGING: {
    loki: LoggingLokiForm,
    elk: LoggingElkForm,
  },
  SECRETS: {
    vault: SecretsVaultForm,
    "k8s-csi": SecretsK8sCsiForm,
  },
  SECURITY: {
    trivy: SecurityTrivyForm,
    snyk: SecuritySnykForm,
  },
  SERVICE_MESH: {
    istio: ServiceMeshIstioForm,
    linkerd: ServiceMeshLinkerdForm,
  },
  DATABASE: {
    "postgres-operator": DatabasePostgresForm,
    "mongodb-operator": DatabaseMongoForm,
  },
};

const DOMAIN_DEPENDENCIES: Record<DomainType, DomainType[]> = {
  PROGRESSIVE_DELIVERY: ["MONITORING"],
  SERVICE_MESH: ["MONITORING"],
  DATABASE: [],
  CICD: [],
  MONITORING: [],
  LOGGING: [],
  SECRETS: [],
  SECURITY: [],
  INFRA: [],
};
```

### 10.8 Feature Flag Management

```mermaid
flowchart TD
    PAGE["FlagPage\n2-panel layout\nselectedFlagId synced to URL search param flagId\ndeep-linkable without nested route"]

    LEFT["Left Panel — FlagList\nSearch input — filter local from cache\nstaleTime 10s + refetchOnWindowFocus\nFlag cards: key + type + status badge + rule count\nNew Flag button — opens FlagCreateSheet"]

    CREATE["FlagCreateSheet\nKey input — auto-format lowercase hyphen\nShows SDK usage preview inline: client.getBooleanValue key false\nType selector: BOOLEAN STRING NUMBER JSON\nDefault value input — type changes input widget\nDescription optional\nCreates with status DRAFT"]

    RIGHT["Right Panel — FlagDetail\nFlag header: key + type + status badge\nDescription editable\nDefault value — type-appropriate input"]

    RULES["RuleList\ndnd-kit drag to reorder\nRules evaluated top to bottom — priority order\nAdd Rule button\nSave Rules button — PUT bulk replace\nSends lastKnownUpdatedAt for optimistic lock\n409 Conflict shows toast and invalidates cache\nv4.5: load GET envs/:envId/rules - ids + updatedAt\nPUT sends ids back so bucket_salt is kept (I1)"]

    RULECARD["RuleCard per rule — v4: hai nua tach roi\nAI KHOP: ALL / USER_BASED / ATTRIBUTE_BASED / SEGMENT\n  dynamic condition form from RULE_FORM_MAP\nPHUC VU GI: serve = mot variant HOAC phan phoi theo trong so\n  ServeEditor: tab Single | tab Distribution\n  Distribution: slider moi variant, tong phai = 100 phan tram\nReorder handles + delete button"]

    SNIPPET["SDK Code Snippet\nLanguage tab: Node.js Python\nCopy to clipboard button\nStatic — no API call needed"]

    ACTIONS["Flag Actions\nActivate button — MAINTAINER + confirm dialog — PATCH status ACTIVE — triggers SSE push\nArchive button — MAINTAINER\nv4.5: rollout live gives 409 ROLLOUT_IN_PROGRESS + resourceId: show warning dialog\nLifecycle and stickiness changes, prod enable or default change: confirm dialog, type flag key (428 CONFIRMATION_REQUIRED)\nType cannot change if rules exist: show disabled tooltip"]

    PAGE --> LEFT
    PAGE --> RIGHT
    LEFT --> CREATE
    RIGHT --> RULES
    RIGHT --> SNIPPET
    RIGHT --> ACTIONS
    RULES --> RULECARD
```

**RULE_FORM_MAP — [v4] tách "ai khớp" khỏi "phục vụ gì":**

```typescript
// Nửa thứ nhất: AI KHỚP (condition)
const RULE_FORM_MAP = {
  ALL: null,                                // không có form — khớp mọi người
  USER_BASED: UserBasedRuleForm,            // userIds tag input
  ATTRIBUTE_BASED: AttributeBasedRuleForm,  // attribute + operator + value
  SEGMENT: SegmentPickerForm,               // chọn Segment đã định nghĩa
};

// Nửa thứ hai: PHỤC VỤ GÌ (serve) — dùng chung cho MỌI loại rule ở trên
const SERVE_FORM_MAP = {
  variant: SingleVariantSelect,             // chọn 1 variant
  distribution: WeightedDistributionForm,   // slider mỗi variant, chặn lưu nếu tổng ≠ 100%
};
```

> **Vì sao `PercentageRuleForm` của v3 bị bỏ:** nó gộp hai khái niệm vào một, nên "10% người dùng ở VN" không diễn đạt được (phải chọn *hoặc* phần trăm *hoặc* thuộc tính), và chia ba variant bằng chuỗi rule cho ra 33/22/45 thay vì 33/33/34 vì rule thứ hai chỉ nhận phần còn lại. Tách ra thì `ATTRIBUTE_BASED` + `distribution` giải quyết cả hai, và **`distribution` chính là thứ mà rollout FLAG_LEVEL ramp** (§7.7) — không tách thì C1 không có chỗ để tác động.

```typescript

const VALUE_INPUT_MAP = {
  BOOLEAN: BooleanToggleInput,
  STRING: TextInput,
  NUMBER: NumberInput,
  JSON: JsonTextareaInput,
};
```

### 10.9 Rollout Dashboard

```mermaid
flowchart TD
    PAGE["RolloutPage\n2-panel layout\nselectedRolloutId synced to URL search param"]

    LEFT["Left Panel — RolloutList\nStatus icons: IN_PROGRESS PAUSED DONE FAILED\nStrategy label: Canary A-B Blue-Green\nCurrent traffic percentage for IN_PROGRESS\nNew Rollout button — opens RolloutCreateSheet"]

    CREATE["RolloutCreateSheet — v4\nBuoc 1 SCOPE: FLAG_LEVEL hay SERVICE_LEVEL\n  FLAG_LEVEL: chon flag + variant + rule se ramp + workload (service_name) [v4.4]\n  SERVICE_LEVEL: chon workload + image tag moi\nBuoc 2 CONTROL MODE — chi hien khi SERVICE_LEVEL\n  tool-driven mac dinh | udp-driven\n  BLUE_GREEN bi vo hieu hoa khi scope = FLAG_LEVEL\nBuoc 3 PROBE: goi POST /rollouts/probe truoc khi cho Next\n  pha 1 theo workload [v4.4]; hasSeries = false thi CHAN, hien MetricsSetupGuide\nBuoc 4 NHIP: stepPercent, stepInterval (dwell),\n  analysisInterval (nhip do) — hai o TACH ROI, co giai thich\nBuoc 5 NGUONG: errorRate, relativeErrorRate, minErrors,\n  latencyP99, warmUpRequests, maxConsecutiveBreaches\nCalls POST /rollouts + Idempotency-Key"]

    GUIDE["MetricsSetupGuide — man 422 (v4)\nHien khi probe tra hasSeries = false\nNoi ro: workload chua xuat metric (pha 1) [v4.4]\nCode snippet dung ngon ngu cua project\nNut Kiem tra lai — goi probe lai\nKHONG cho tao rollout chay mu"]

    RIGHT["Right Panel — RolloutDetail\nRoutes to strategy-specific component\nCanaryDetail or BlueGreenDetail or AttributeSplitDetail"]

    CANARY["CanaryDetail\nTrafficSplitBar: canary percent vs stable percent\nStepsTimeline: each step with status check pass fail\nHealthMetricsPanel: error rate + latency + RPS\nPause Resume Rollback Promote buttons per status\nAutoRollbackBanner when fail_reason = AUTO_ROLLBACK"]

    BLUEGREEN["BlueGreenDetail\nBlue panel: current stable version\nGreen panel: new version under test\nSmoke test progress\nSwitch Traffic button — manual promote\nRollback button"]

    ABTEST["AttributeSplitDetail — v4 doi ten\nSo sanh metric KY THUAT giua hai nhanh\nKem canh bao: hai nhom khac nhau ve ban chat\n  nen chenh lech KHONG quy duoc cho nhanh flag\nKHONG hien conversion rate hay p-value:\n  he thong khong lam suy luan thong ke (7.2)\nChi Manual Promote hoac Rollback — khong auto"]

    NOMETA["No metrics source warning\nKhi khong co capability metrics.query\nAuto-rollback se khong hoat dong\nLink bat domain Monitoring"]

    PAGE --> LEFT
    PAGE --> RIGHT
    LEFT --> CREATE
    CREATE --> GUIDE
    RIGHT --> CANARY
    RIGHT --> BLUEGREEN
    RIGHT --> ABTEST
    RIGHT --> NOMETA
```

**useRollout hook — polling by status:**

```typescript
function useRollout(rolloutId: string) {
  return useQuery({
    queryKey: ["rollout", rolloutId],
    queryFn: () => api.get(`/projects/${projectId}/rollouts/${rolloutId}`),
    refetchInterval: (data) => {
      if (data?.status === "IN_PROGRESS") return 5_000;
      if (data?.status === "PAUSED") return 10_000;
      if (data?.status === "PENDING") return 5_000; // [v4.4] đang chờ nhãn ff (probe pha 2) — lý do HOLD đổi theo
      return false; // DONE or FAILED — stop polling
    },
    refetchOnWindowFocus: (query) => {
      const s = query.state.data?.status;
      return s !== "DONE" && s !== "FAILED";
    },
    staleTime: 0,
  });
}
```

**useGlobalRolloutWatcher — notify when auto-rollback happens on other tabs:**

```typescript
function useGlobalRolloutWatcher(projectId: string) {
  const prevRef = useRef<RolloutSession[]>([]);

  useQuery({
    queryKey: ["rollouts-active", projectId],
    queryFn: () =>
      api.get(`/projects/${projectId}/rollouts?status=IN_PROGRESS`),
    refetchInterval: 15_000,
    onSuccess: (data) => {
      const failed = prevRef.current.filter(
        (prev) => !data.find((curr) => curr.id === prev.id),
      );
      failed.forEach((session) => {
        toast.info(`Auto-rollback executed for ${session.versionNew}`, {
          action: {
            label: "View details",
            onClick: () => navigate(`/rollouts/${session.id}`),
          },
        });
      });
      prevRef.current = data;
    },
  });
}
```

### 10.10 Shared / Global

> **[v4.11, Plan #55, D-P48] Nhóm và lời mời.** Thanh bên có mục **Nhóm** (`users-round`). Tab Cài đặt › Thành
> viên có ba phần: thành viên trực tiếp (nút **Mời**: người đã có tài khoản vào ngay; email chưa có tài khoản ⇒
> máy chủ trả 404 và Portal tạo lời mời bằng đường dẫn, hiện đường dẫn MỘT lần trong hộp có nút chép), lời mời
> đang chờ (chỉ OWNER: tạo lại đường dẫn, thu hồi; lời đã quá hạn đánh dấu "Đã hết hạn"), và **Nhóm có quyền**
> (kèm tên người của từng nhóm — ai xem được project thì thấy mọi người vào được nó). Đường dẫn mời là
> `/invite#<token>`: fragment không bao giờ tới máy chủ. Trang `/invite` cất token vào sessionStorage của thẻ rồi
> xoá nó khỏi thanh địa chỉ, nên đăng nhập/tạo tài khoản chỉ mang `redirectTo=/invite` — token không bao giờ lên
> query string (thứ có đi lên máy chủ và vào lịch sử).

> **[v4.11, Plan #54, D-P46/D-P47] Ngôn ngữ và giao diện.** Portal có hai ngôn ngữ (Tiếng Việt, English) và ba
> lựa chọn giao diện (Sáng, Tối, Theo hệ thống). Chữ nằm ở `*.messages.ts(x)` cạnh component, khai bằng
> `defineMessages({ vi, en })` — bản `en` có kiểu của bản `vi` nên thiếu một câu là lỗi biên dịch; chữ có tham số
> là hàm (TypeScript kiểm tham số). Bảng nhãn dùng chung giữa nhiều phân hệ là hàm tra đọc ngôn ngữ lúc gọi
> (`jobStateLabel`, `domainStatusLabel`…), như `formatNumber`. Ngôn ngữ: lựa chọn tay › trình duyệt › tiếng Việt,
> lưu ở localStorage như giao diện (một sở thích hiển thị, §10.4 không cấm). Không dịch dữ liệu người dùng và câu
> do máy chủ tự sinh (§16).

**React Query global config:**

```typescript
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (failureCount, error) => {
        const status = (error as AxiosError)?.response?.status;
        if (status && status >= 400 && status < 500) return false;
        return failureCount < 2;
      },
      refetchOnWindowFocus: true,
    },
    mutations: {
      onError: (error, _vars, _ctx, mutation) => {
        if (mutation.meta?.suppressGlobalError) return;
        toast.error(extractErrorMessage(error));
      },
    },
  },
});
```

**extractErrorMessage:**

```typescript
function extractErrorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as { error?: { message?: string } };
    if (data?.error?.message) return data.error.message;
    if (error.response?.status === 403) return "You do not have permission";
    if (error.response?.status === 404) return "Resource not found";
    if (error.code === "ECONNABORTED")
      return "Connection timeout — please retry";
    if (!error.response) return "Network connection lost";
  }
  return "An unexpected error occurred";
}
```

**StatusBadge config:**

```typescript
const STATUS_CONFIG = {
  ACTIVE: { variant: "success", label: "Active" },
  DRAFT: { variant: "secondary", label: "Draft" },
  PROVISIONING: { variant: "info", label: "Provisioning" },
  ERROR: { variant: "destructive", label: "Error" },
  DONE: { variant: "success", label: "Done" },
  FAILED: { variant: "destructive", label: "Failed" },
  IN_PROGRESS: { variant: "info", label: "In Progress" },
  PAUSED: { variant: "warning", label: "Paused" },
  ARCHIVED: { variant: "secondary", label: "Archived" },
} as const;
```

**Error Boundary — 2 levels:**

```typescript
// Level 1: __root.tsx — catches fatal crashes
// Level 2: each tab Outlet — prevents one tab crashing the entire layout
<ErrorBoundary fallback={<TabErrorState onRetry={() => window.location.reload()} />}>
  <Outlet />
</ErrorBoundary>
```

**Vite proxy (CORS local dev):**

```typescript
// vite.config.ts
export default defineConfig({
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
    },
  },
});
// FE localhost:5173/api/* → proxied to BE localhost:3000/api/*
// Same origin → httpOnly cookies work correctly
```

**Toast rules:**

```
Toast notification:   success, info, light warning — no user action needed
Dialog confirmation:  destructive actions — promote, rollback, archive, tool switch
Inline error:         form validation — always near the field, never toast
```

### 10.11 Admin UI

**4 màn hình — dùng shadcn DataTable:**

```
/admin/users
  DataTable: id, email, name, role, created_at
  Action per row: toggle role USER to ADMIN or back
  API: PATCH /admin/users/:id/role

/admin/projects
  DataTable: name, owner email, status, cloud provider, created_at
  Filter by status dropdown

/admin/credentials
  DataTable: project name, provider, mode, is_active, created_at

/admin/system
  Health check cards for each service:
    udp-core-backend, udp-feature-flag-service, udp-pd-controller
  DB connection status
  Auto-refresh every 30s
```

> **[v4.11, Plan #53, D-P42] Bảng điều khiển nền tảng.** `/admin` là một KHUNG riêng của nhà phát hành (thanh
> bên tối bằng token `--console-*`, nhãn "Nhà phát hành", crumb "Bảng điều khiển"), dùng chung `Shell` với
> Portal (menu điện thoại, bỏ qua tới nội dung, khu tài khoản). Lối vào là menu tài khoản, chỉ hiện với
> PLATFORM_ADMIN. `/admin` về **`/admin/overview`**: hàng tín hiệu của máy chạy UDP (CPU và RAM so với dung
> lượng, kèm "nguy cơ bị thu hồi khi rảnh" so mức LÚC NÀY với ngưỡng 20% của Oracle; dữ liệu PostgreSQL so với
> ổ; sao lưu gần nhất; hạn chứng chỉ; bản phát hành; ba service và database), rồi số liệu nền tảng, job,
> project theo cloud, tài nguyên mồ côi và mười công cụ bật nhiều nhất. Người dùng, Project, Job lỗi có trang
> (`offset`, `total` từ máy chủ) và bộ lọc trên URL; lỗi của job đọc được (`bước: câu`), JSON thô trong "Chi
> tiết kỹ thuật".

> **[v4.11, Plan #57, D-P50] Kiến trúc nền tảng (`/admin/architecture`).** Sơ đồ C4 container + deployment của
> CHÍNH UDP: khung máy ảo Oracle Always Free (tên máy, số lõi và RAM, k3s, bản phát hành, "0 đồng") chứa Portal,
> core-backend, flag-service, pd-controller, PostgreSQL và sao lưu hằng đêm; bên trái Developer, Nhà phát hành, SDK
> trong ứng dụng, Object Storage; bên phải pipeline CI, cloud, Prometheus và cluster của khách. Cạnh ghi giao thức
> theo lời gọi CÓ THẬT trong mã: HTTPS, REST + SSE, SSE · OFREP, webhook, HTTP nội bộ (S1 → S2, S3 → S2), metrics ·
> token (S3 → S1 — S3 xin metrics và token cluster 1 giờ qua S1, D-P30), SQL · pg-boss, LISTEN/NOTIFY, SQL · lease,
> API cloud, metrics.query (S1 → Prometheus của khách), token 1 giờ (S3 → cluster), pg_dump, lưu bản dump.
> PostgreSQL đứng giữa S1 (trên), S2 (trái), S3 (phải): bốn khối gọi nhau đôi một mà không cạnh nào xuyên thẻ;
> S3 → S2 đi vòng dưới. Sức khoẻ sống từ ba route sẵn có (`/admin/system/health`, `/admin/platform`,
> `/admin/overview`) — Portal mang trạng thái chứng chỉ HTTPS; tín hiệu vắng ⇒ "Không rõ" kèm lý do. Ba thanh
> ngân sách (CPU, RAM, ổ PostgreSQL), bốn con số (người dùng, project theo trạng thái, deploy 7 ngày, project
> theo cloud), bản bảng thay thế. Không route mới.

> **[v4.11, Plan #56, D-P49] Bằng chứng thực nghiệm (`/admin/evidence`).** Một thẻ cho MỖI phép đo của §14 (và
> hai phép đo bổ sung có tệp thô: I34, danh sách flag), nhóm theo đóng góp (C1, C2, C3, số liệu nền, cần người
> thật). Trạng thái SUY RA, không khai tay: có tệp thô trong `docs/measurements/raw/` ⇒ "Đã đo", hoặc "Đo một
> phần" khi sổ nợ còn mục của chính phép đo; E10 là "Số sống"; không tệp ⇒ "Chưa đo" kèm điều kiện và mã sổ nợ.
> Số tĩnh đọc THẲNG từ tệp thô lúc build (một chunk riêng, nạp khi mở trang) qua schema chung
> `@udp/shared-types/measurements` — tệp mới nhất theo tên là số chính thức; tệp không qua schema hiện thẻ lỗi
> nói đúng trường. Biểu đồ nhóm (`CategoryChart`: ô lưới × tối đa bốn chuỗi, thang log khi dữ liệu trải nhiều
> bậc, ngưỡng) cho E1, E3, E4, E7, E8, E14, I34, danh sách flag; E10 từ `GET /admin/evidence/dora`. Mọi thẻ có
> **nguồn** (tệp, thời điểm, commit, cây có thay đổi chưa commit kèm sha256 diff, máy, hình học mạng) và nút
> tải tệp thô, tải CSV số thô. Phép kiểm "không trôi" giữ sổ thí nghiệm của Portal bằng đúng bảng §14, mọi tiền
> tố tệp thô có thẻ, mọi mã sổ nợ là một mục có thật.

---

### 10.12 Bổ sung v3 — các màn hình phát sinh từ thiết kế mới

| Màn hình / thành phần | Thuộc lỗ hổng | Mô tả |
| --------------------- | ------------- | ----- |
| **Environment Switcher** (thanh trên, luôn hiện) | B2 | Một dropdown `dev / staging / prod` duy nhất, đặt cạnh tên project. **Mọi** màn hình flag, rollout, deployment đều lọc theo lựa chọn này. Environment production hiển thị nền cảnh báo màu khác — người dùng phải luôn biết mình đang đứng ở đâu |
| **Flag Environment Matrix** | B2 | Bảng flag × environment, mỗi ô là công tắc bật/tắt kèm variant đang mặc định. Nhìn một lần thấy ngay "flag này bật ở dev, tắt ở prod" |
| **Nút Promote config dev → staging** | B2 | Sao chép rule giữa hai environment, hiển thị diff trước khi áp dụng |
| **SDK Keys** (trong Settings của environment) | B1 | Danh sách key: **[v4.9]** `maskedKey` (loại + 6 ký tự cuối), loại (SERVER/CLIENT), lần dùng cuối, nút thu hồi. Key mới hiện plaintext **đúng một lần** trong modal có nút copy, kèm cảnh báo không thể xem lại. Key chưa dùng bao giờ sau 7 ngày được đánh dấu |
| **Members** | B12 | Mời theo email, đổi role, chuyển quyền OWNER (có xác nhận hai bước). Ma trận quyền hiển thị ngay trong UI để người dùng hiểu mỗi role làm được gì |
| **Audit Log** | B12 | Bảng lọc theo hành động / người / khoảng thời gian; mỗi dòng mở ra diff `before` → `after` đã redact |
| **Domain Config — validate trực tiếp** | B11 | Gọi `POST /domains/validate` sau mỗi thay đổi (debounce 400ms). Lỗi hiện ngay tại chỗ kèm **nút hành động**: "Flagger cần Service Mesh → **Bật Istio**". Panel bên phải vẽ thứ tự deploy theo bậc |
| **Provisioning Log Stream** | B4 | Thay vì chỉ một spinner và polling 5s, màn hình provisioning stream log qua SSE: đang ở bước nào, tài nguyên nào đã tạo, còn lại bao lâu. Job `FAILED` có nút **Retry từ bước dang dở** và **Hủy + dọn tài nguyên** |
| **Cost Preview** | B14 | Ở bước Preview của wizard: chi phí ước tính/tháng, bảng phân tách theo hạng mục, và ô nhập TTL cho project |
| **Preflight Permissions** | B13 | Sau khi nhập credential: danh sách quyền còn thiếu kèm policy JSON mẫu có nút copy — không để người dùng đoán từ thông báo lỗi của SDK cloud |
| **Rollout Dashboard — "vì sao đang đứng yên"** | B10 | Hiển thị `lastDecision.reason` nổi bật: *"Đang chờ đủ dữ liệu: 34/100 request"* hoặc *"errorRate 0.08 > 0.05, lần 2/2 → sắp rollback"*. Người dùng không bao giờ phải đoán tại sao thanh tiến trình không nhúc nhích |
| **Rollout — trạng thái intent** | B3 | Sau khi bấm PAUSE/ROLLBACK, nút chuyển sang *"Đang thực hiện…"* cho tới khi nhận được event thực thi, phản ánh đúng ngữ nghĩa `202 Accepted` |
| **Flag Cleanup Center** | B15 | Danh sách flag `UNUSED` / `SETTLED` / `STALE_DRAFT` kèm biểu đồ phân bố variant và nút Archive hàng loạt — **[v4.9]** nút đó gọi `POST …/flags/bulk-archive`, tối đa 20 flag mỗi lô, xác nhận bằng gõ lại TÊN PROJECT |
| **Flag Evaluation Tester** | B7 | Nhập context giả (targetingKey, thuộc tính) → hiện `value`, `variant`, `reason`, và **rule nào đã khớp**. **[v4.6]** Thử được cả flag DRAFT (đánh dấu: SDK chưa thấy nó). Công cụ debug quan trọng nhất của bất kỳ hệ feature flag nào |

**Ảnh hưởng tới routing:** thêm tham số `envId` vào search params của các route flag/rollout/deployment (TanStack Router giữ type-safe), với giá trị mặc định là environment không phải production có `rank` nhỏ nhất — để một cú refresh trang không vô tình đưa người dùng vào ngữ cảnh production.

**Ảnh hưởng tới state:** `Zustand` thêm `environmentStore` (environment đang chọn, danh sách environment của project). `TanStack Query` key của mọi query liên quan flag/rollout phải chứa `envId`, nếu không dữ liệu của `dev` sẽ bị cache lẫn sang `prod` — đây là loại lỗi rất khó phát hiện bằng mắt.

### 10.13 Bổ sung v4 — màn hình phát sinh từ ADR-06, capability rebind và day-2

| Màn hình / thành phần | Nguồn | Mô tả |
| --------------------- | ----- | ----- |
| **Provider Picker** khi `AMBIGUOUS_PROVIDER` | §5.3 | Cả Prometheus và VictoriaMetrics cùng cung cấp `metrics.query`. Dialog liệt kê ứng viên kèm `version` của capability, người dùng chọn, lưu vào `CapabilityPreference` qua `PUT /capability-preferences`. v3 hứa "dropdown" nhưng không có chỗ lưu, nên worker restart là mất lựa chọn |
| **Version Mismatch badge** | §5.3 | Khác `MISSING_CAPABILITY` ở chỗ provider **có mặt** nhưng sai semver. Thông báo phải nói được cả hai vế: "Flagger cần `metrics.query` tương thích PromQL (`^2`); Datadog cung cấp `1.0.0` (DQL)". Hai nút: đổi nguồn metrics, hoặc đổi sang Argo Rollouts |
| **Rebind Preview** trước khi lưu domain | §8.2 | `POST /domains/validate` trả `rebindPlan`. Trước khi người dùng xác nhận đổi tool, hiện danh sách consumer sẽ bị `onDependencyChanged()` và cảnh báo thứ tự "deploy mới → rebind → teardown cũ". Đây là thao tác chạm vào production nên không được im lặng |
| **Drift badge + Diff viewer** | §8.6 | Trên thẻ mỗi domain: "Đã trôi cấu hình, phát hiện 2 giờ trước". Mở ra là `helm diff` dạng hai cột. **Không có nút "tự sửa"** — chỉ có "Áp lại cấu hình mong muốn" kèm xác nhận, vì trôi thường là người vận hành cố ý vá nóng |
| **Upgrade dialog** | §8.6 | Chọn phiên bản đích, hiện changelog, và **kết quả chạy lại validator với khai báo capability mới** trước khi cho bấm. Bị chặn kèm giải thích nếu project đang có rollout `IN_PROGRESS` |
| **MetricsSetupGuide** (màn 422) | §6.6, §8.5 | Chặn tạo rollout khi `probe()` báo `hasSeries = false` (**[v4.4]** pha 1: workload chưa có metric; rollout PENDING đang chờ nhãn `ff` hiện lý do HOLD của pha 2 ở trang chi tiết). Hiện đúng đoạn code cần thêm theo ngôn ngữ của project (Node.js hoặc Python), nút "Kiểm tra lại". Đây là điều kiện để C1 **không bao giờ chạy mù** |
| **Rollout Detail: baseline + đối chứng** | §7.1, §7.4 | Biểu đồ vẽ **hai** đường: nhánh canary và nhánh baseline, kèm vạch ngang `baselinePercentage` là mốc rollback sẽ về. Hiện `zScore` và cả hai truy vấn PromQL đã chạy, để người dùng kiểm chứng được quyết định của hệ thống thay vì phải tin |
| **Rollout Detail: hai nhịp tách rời** | §7.1 | Hai đồng hồ đếm riêng: "phân tích lại sau 12s" và "đủ dwell để promote sau 3m40s". Người dùng phải thấy được rằng hệ thống **vẫn đang đo** trong lúc chờ dwell, nếu không màn hình đứng yên 5 phút trông như treo |
| **Breach streak indicator** | §7.1 | "Vượt ngưỡng 1/2, sẽ rollback nếu lần đo tới vẫn vượt" — trạng thái quan trọng nhất mà v3 không hiển thị |
| **SDK Keys: giải thích hai chế độ** | ADR-03 | Không chỉ liệt kê `SERVER`/`CLIENT`. Mỗi loại kèm một dòng nói rõ cơ chế và hệ quả: SERVER đánh giá tại chỗ, nhận toàn bộ rule, chỉ dùng ở backend; CLIENT gửi context lên và nhận kết quả, **rule không bao giờ rời server**, dùng được ở trình duyệt. Kèm snippet OFREP tương ứng |
| **Admin: Orphan Resources** | §4.4, §8.1 | Bảng `ProvisionedResource` có `status = ORPHAN_SUSPECTED`, nhóm theo project và region, kèm ước tính chi phí đang chạy và nút dọn từng cái. Đây là màn hình duy nhất nhìn thấy tiền đang bị đốt |
| **Admin: Domain Catalog** | §2.2, §5.3 | Chỉ đọc: 16 domain của bản khai nền tảng, `is_available`, số project đang dùng. Cố tình **không có nút sửa** — bảng này chỉ owner ghi (job migrate, seed; **[v4.12, Plan #64]**), một nút sửa trên UI sẽ phá bất biến I29 |

**Ảnh hưởng tới routing:** thêm `/app/projects/:id/domains/:type` (chi tiết một domain: drift, version, binding đang cung cấp) và `/admin/catalog`.

> **[v4.11, Plan #53] Màn thêm.** `/app/home` (Trang chủ), `/app/projects/:id/architecture` (Kiến trúc),
> `/app/projects/:id/monitoring` (Giám sát), `/admin/overview` (Tổng quan của Bảng điều khiển). Thanh bên của
> project thêm "Kiến trúc" (`network`) và "Giám sát" (`activity`) ngay sau Tổng quan.

### 10.14 Bản đồ màn hình, endpoint, query key và quy tắc invalidate [NEW v4]

§10.12 đã cảnh báo bằng chữ: *"query key của mọi query liên quan flag/rollout phải chứa `envId`, nếu không dữ liệu của `dev` sẽ bị cache lẫn sang `prod`"*. Một cảnh báo bằng chữ sẽ bị quên ở màn hình thứ mười. Bảng này biến nó thành hợp đồng, và **hai cột cuối mới là phần quan trọng** — đó là nơi bug "bấm xong không thấy gì đổi" và bug lẫn cache giữa environment sinh ra.

| Màn hình | Endpoint chính | Query key | Invalidate khi |
| -------- | -------------- | --------- | -------------- |
| Project List | `GET /projects` | `["projects"]` | Tạo, xóa, đổi tên project |
| Project Dashboard | `GET /projects/:id` | `["project", projectId]` | Job xong, đổi quota hoặc TTL |
| Provisioning Log | `GET /projects/:id/jobs/:jobId/stream` | `["job", projectId, jobId]` | SSE đẩy, hoặc job chuyển trạng thái |
| Domain Config | `GET /projects/:id/domains` | `["domains", projectId]` | `PUT /domains` thành công, job `DOMAIN_APPLY` xong, `PUT /capability-preferences` |
| Domain Catalog | `GET /domains/catalog` | `["catalog"]` | **Không bao giờ** trong một phiên — `staleTime: Infinity`, vì catalog chỉ đổi khi service khởi động lại hoặc job migrate chạy — cả hai đi kèm một lần triển khai |
| Domain Detail (day-2) | `GET /projects/:id/domains/:type/drift` | `["drift", projectId, type]` | Chạy `POST /drift`, hoặc `upgrade` xong |
| **Flag List** | `GET /projects/:id/flags?envId=` | `["flags", projectId, **envId**, [v4.9] include]` | Tạo hoặc archive flag, SSE `flag_changed` |
| **Flag Detail** | `GET /projects/:id/flags/:flagId` + [v4.5] `GET …/envs/:envId/rules` | `["flag", projectId, flagId, **envId**]` | Lưu rule, bật/tắt theo env, SSE `flag_changed` |
| **Flag Env Matrix** | `GET /projects/:id/flags/:flagId/envs` | `["flagEnvs", projectId, flagId]` | Bật/tắt ở **bất kỳ** env nào — đây là màn hình duy nhất **cố ý** không scope theo env |
| Flag Cleanup Center | `GET /projects/:id/flags/stale` | `["staleFlags", projectId]` | Archive hàng loạt |
| **[v4.9] Flag Stats** | `GET …/flags/:flagId/stats` | `["flagStats", projectId, flagId, envId, days, granularity, tz]` | Đổi cửa sổ, granularity hay tz |
| **[v4.9] Segments** | `GET /projects/:id/segments` | `["segments", projectId]` | Tạo, sửa, xoá segment — **project-scope**, khai vào danh sách miễn trừ của I38 cạnh Flag Env Matrix |
| **[v4.9] Segment Detail** | `GET …/segments/:segmentId` | `["segment", projectId, segmentId]` | Sửa segment — **project-scope**, cùng danh sách miễn trừ |
| **Rollout List** | `GET /projects/:id/rollouts?envId=` | `["rollouts", projectId, **envId**]` | Tạo rollout, rollout kết thúc |
| **Rollout Detail** | `GET /projects/:id/rollouts/:rid` | `["rollout", projectId, rid]` | Ghi intent; **polling theo status**: 5s khi `IN_PROGRESS`, dừng hẳn khi `DONE`/`FAILED` |
| **Deployments** | `GET /projects/:id/deployments?envId=` | `["deployments", projectId, **envId**]` | Webhook mới về (qua polling) |
| DORA | `GET /projects/:id/metrics/dora` | `["dora", projectId, envId, range]` | Đổi khoảng thời gian |
| Members | `GET /projects/:id/members` | `["members", projectId]` | Mời, đổi role, chuyển OWNER |
| Audit Log | `GET /projects/:id/audit` | `["audit", projectId, filters]` | Đổi bộ lọc |
| SDK Keys | `GET /.../environments/:envId/keys` | `["sdkKeys", projectId, envId]` | Tạo hoặc thu hồi key |
| Admin Orphan | `GET /admin/orphan-resources` | `["orphans"]` | Dọn một tài nguyên |
| **[v4.11, Plan #53] Trang chủ** | `GET /home` | `["home"]` — khai miễn trừ I38: gom mọi project, env nằm trong từng dòng | `staleTime` 30 giây, làm mới khi quay lại tab |
| **[v4.11, Plan #53] Kiến trúc**, thẻ Cloud, lưới sức khoẻ | `GET /projects/:id/architecture` | `["architecture", projectId]` — miễn trừ I38: sơ đồ cả project | Đổi domain, job xong (qua polling của trang) |
| **[v4.11, Plan #57] Kiến trúc: Tổng quan hệ thống** | `GET /projects/:id/architecture` (có `deploys`), `GET /projects/:id/metrics/red?envId=<production>&range=6h` | `["architecture", projectId]`, `["red", projectId, envId, "6h"]` — cùng mục cache với trang Giám sát | Như Kiến trúc; RED không thử lại khi lỗi |
| **[v4.11, Plan #57] Admin Kiến trúc nền tảng** | `GET /admin/system/health`, `GET /admin/platform`, `GET /admin/overview` | `["admin", "system"]`, `["admin", "platform"]`, `["admin", "overview"]` — cùng mục cache với Tổng quan | Sức khoẻ mỗi 30 giây, số liệu mỗi 60 giây |
| **[v4.11, Plan #53] Giám sát RED** | `GET /projects/:id/metrics/red?envId&range` | `["red", projectId, **envId**, range]` | Mỗi 60 giây, đổi khoảng |
| **[v4.11, Plan #53] Chi phí theo ngày** | `GET /projects/:id/cost?days=` | `["cost", projectId, days]` | Đổi cửa sổ |
| **[v4.11, Plan #53] Admin Tổng quan** | `GET /admin/overview`, `GET /admin/platform` | `["admin", "overview"]`, `["admin", "platform"]` | Mỗi 60 giây |
| **[v4.11, Plan #53] Admin danh sách** | `GET /admin/users`, `/admin/projects`, `/admin/jobs` với `offset` | `["admin", …, bộ lọc, offset]` | Đổi vai (người dùng) |
| **[v4.11, Plan #56] Bằng chứng** | tệp thô nạp lúc build; `GET /admin/evidence/dora?days=` | `["measurements"]` (staleTime vô hạn), `["admin", "evidenceDora", days]` | Không trong phiên — tệp thô đổi khi build lại; đổi cửa sổ E10 là một mục cache khác |
| **[v4.11, Plan #55] Nhóm** | `GET /teams`, `GET /teams/:teamId`, `GET /teams/:teamId/invitations` | `["teams"]`, `["team", teamId]`, `["teamInvitations", teamId]` | Tạo, đổi tên, xoá nhóm; thêm, đổi vai, gỡ thành viên; mời, thu hồi. Rời hay xoá nhóm làm mới cả `["home"]` và `["projects"]` — quyền đến từ nhóm mất ngay |
| **[v4.11, Plan #55] Thành viên của project** | `GET /projects/:id/invitations`, `GET /projects/:id/teams` | `["projectInvitations", projectId]`, `["projectTeams", projectId]` | Mời (kể cả khi "Mời" rơi sang tạo đường dẫn vì email chưa có tài khoản), thu hồi; cấp, đổi vai, gỡ quyền của nhóm |
| **[v4.11, Plan #55] Nhận lời mời** | `POST /invitations/lookup` (đọc) | `["invitation", token]` — chỉ trong bộ nhớ của trang | Nhận xong làm mới `["home"]`, `["projects"]`, `["teams"]` |

**Quy tắc, và cách cưỡng chế:**

| Quy tắc | Cưỡng chế |
| ------- | --------- |
| Mọi hook đọc dữ liệu **thuộc phạm vi environment** phải có `envId` trong query key | **Bất biến I38**: test duyệt toàn bộ hook trong `api/`, đối chiếu với danh sách hook env-scoped khai tường minh; thêm hook mới mà quên `envId` là **fail build** |
| Ngoại lệ phải **khai tường minh**, không phải bỏ sót âm thầm | `Flag Env Matrix` cố ý không scope theo env vì nó hiển thị *mọi* env cùng lúc. Khai vào danh sách miễn trừ, giống cách I10 miễn trừ route. **[v4.9]** Cùng danh sách: `["segments", projectId]` và `["segment", projectId, segmentId]` — segment thuộc PROJECT, một bản dùng ở mọi environment (§2.2), nên `envId` trong khoá sẽ là một lời nói dối về phạm vi dữ liệu |
| Polling phải **tự dừng** | `refetchInterval` là hàm của `status`, trả `false` khi `DONE` hoặc `FAILED`. Không có điều này thì một tab mở quên sẽ poll mãi mãi |
| SSE và React Query không được đá nhau | SSE **chỉ gọi `invalidateQueries`**, không tự ghi vào cache. Ghi thẳng vào cache tạo ra hai nguồn sự thật ở phía client — đúng thứ ADR-05 tránh ở phía server. **[v4.11, Plan #41]** Luồng là `GET /projects/:id/stream` (khung project mở một luồng); `flag_changed` làm mới mọi key cấu hình flag/segment của project; `ready` sau một lần nối lại cũng làm mới |

**Ảnh hưởng tới state:** `RolloutDetail` phải phân biệt ba trạng thái "đang chờ" mà v3 gộp làm một: chờ đủ dữ liệu (`warmUp`), chờ cửa sổ metric ổn định sau bậc mới (`window`), và chờ đủ dwell (`dwell`). Gộp lại thì mọi thứ đều hiện "đang chờ" và người dùng không biết có nên lo hay không.

### 10.15 Portal như đã dựng — những chỗ lệch §10.1–§10.14 và vì sao [v4.11]

Plan #25 dựng Portal theo §10 và theo bản mẫu đã duyệt (`docs/design/`). Mỗi dòng dưới đây là một chỗ mã **cố ý** khác chữ của §10; giữ chữ cũ thì tài liệu nói một đằng, mã làm một nẻo.

| Mã | Mục | §10 viết | Portal làm | Vì sao |
| -- | --- | -------- | ---------- | ------ |
| D-P1 | §10.1 | shadcn/ui + Tailwind | CSS của bản mẫu đã duyệt, chép **nguyên văn** (`prototype.css`) + `portal.css` chỉ dùng token; icon Lucide | Bản mẫu là chuẩn (DESIGN.md). Chép nguyên văn biến "giống bản mẫu" thành một phép so kiểm được (`design-lint.test.ts`), không phải một lời hứa |
| D-P2 | §10.1 | Axios + interceptor | Một hàm `api(schema, path)` trên `fetch` (`lib/http.ts`) | Mọi response parse qua schema dây; thêm Axios chỉ để có interceptor là thêm một lớp mà test phải giả |
| D-P3 | §10.2 | Route theo thư mục (file-based) | Cây route khai bằng mã (`app/router.tsx`) | `router-cli` và `router-plugin` không ràng phiên bản nhau ⇒ hai máy có thể sinh hai `routeTree.gen.ts` khác nhau. Cây khai bằng mã vẫn type-safe và không có tệp sinh để lệch |
| D-P4 | §10.4 | `role: "USER" \| "ADMIN"`; refresh single-flight trong một tab | `platformRole: "USER" \| "PLATFORM_ADMIN"` (đúng §2.2); refresh dưới **Web Locks** (thiếu thì lease localStorage) kèm mốc `udp_refreshed_at` | `refresh()` có phát hiện dùng lại token ⇒ hai tab cùng trình cookie cũ là `revokeFamily`, đăng xuất mọi tab |
| D-P5 | §10.10 | Proxy tới cổng 3000 | Cổng 3001 | Cổng thật của Core Backend (README) |
| D-P6 | §10.10 | `onError` toàn cục cho mutation ⇒ toast | Mỗi form tự quyết: lỗi trường ở cạnh ô nhập, lỗi chung ở toast/hộp thoại | Toast toàn cục chồng lên lỗi trường mà form đã hiện — trái chính quy tắc "Inline error: never toast" của §10.10 |
| D-P7 | §9, §10.6 | Response project không nói vai của người gọi | Mọi response project mang `myRole` do **server** tính | Suy từ `GET /members` tốn thêm một request, đòi quyền đọc danh sách thành viên, và đẩy quyết định phân quyền vào trình duyệt. Portal chỉ dùng nó để ẩn nút |
| D-P8 | §9 | Hình response chỉ khai bằng kiểu TS | Schema dây `.strict()` ở `@udp/shared-types/wire`; server gửi **qua** chúng (`sendJson`), lệch hình ⇒ 500 `ResponseContractError` có log, không phải 400 | `res.json()` biến `Date` thành chuỗi trong khi kiểu nói `Date`; và `ZodError` thoát khỏi controller thành "dữ liệu gửi lên không hợp lệ" cho một bug của server |
| D-P9 | §10.5 | Wizard năm bước | Đủ năm bước: project, cloud, domain, xem trước (chi phí từng mục, thứ tự ResourceStep, thứ tự deploy theo bậc, lý do chặn), tiến độ job; từ bước 2 mọi bước bỏ qua được và làm lại ở Cài đặt > Cloud, trang Domain, trang **Hạ tầng** (mục nav mới, `/infra`) | Người dùng mới hay thiếu một thứ ở giữa (credential chưa kiểm, domain chưa chọn); ép đi hết một mạch là ép họ bỏ project nháp. Trang Hạ tầng là nơi quay lại, và là nơi xem lịch sử các lượt |
| D-P10 | §10.8 | Kéo-thả rule bằng dnd-kit | Nút lên/xuống có nhãn | Dùng được bằng bàn phím và trình đọc màn hình; kéo bằng con trỏ cần trình duyệt thật để kiểm. Sổ nợ: `portal-e2e` |
| D-P11 | §10.9 | Tạo rollout ba chiến lược, hai phạm vi | Chỉ FLAG_LEVEL + CANARY; kiểm trước bằng `canaryPairOf` — CÙNG hàm Service 1 dùng để từ chối. **[v4.11]** Plan #46 thêm ATTRIBUTE_SPLIT; Plan #51 thêm bước SCOPE và SERVICE_LEVEL, ô ma trận khoá theo `serviceLevelIssue` — cùng hàm với Service 1 | Service 3 chưa có executor cho phần còn lại (§7.2); hiện chúng ra chỉ để nhận 422 là nói sai về khả năng hệ thống. Phần tạo rollout trên Prometheus thật đã đo (03/12/2026, `raw/cluster-m2-20261203-0741.json`: probe hai pha qua, `IN_PROGRESS` sau 54,5 s, rollback trả trọng số 0/100 000) |
| D-P12 | §10.12 | Tham số `envId` trên URL | Tham số `env`; id lạ (không thuộc project) bị thay bằng env mặc định | Một id dán từ project khác làm mọi query của trang trỏ sang dữ liệu không thuộc project này |
| D-P13 | §10.14 | Rule đọc trong key của Flag Detail | Key riêng `["flagRules", projectId, flagId, envId]` | Rule có mốc optimistic lock riêng (`FlagEnvConfig.updated_at`); gộp vào key flag thì lưu rule phải nạp lại cả flag |
| D-P14 | DESIGN.md §3 | "Geist có đủ tiếng Việt" (chưa kiểm) | **Đã đo** 25/09/2026: `cmap` của Geist 400/600 và Geist Mono 400 phủ đủ 102 ký tự (U+1EA0–U+1EF9 và 12 chữ cơ sở), thiếu 0 | QĐ-2 quyết bằng phép đo, không bằng metadata npm |
| D-P15 | §9 Deployments | DORA "5 chỉ số" | Bốn chỉ số deploy + tỉ lệ rework, mỗi chỉ số kèm cỡ mẫu; median của 0 mẫu là `null`; rollback tách `auto`/`manual`. MTTR riêng của auto-rollback C1 đo ở harness E5, không ở endpoint | "Chưa có dữ liệu" và "bằng không" là hai câu trả lời khác nhau; MTTR của C1 cần mốc bắt đầu sự cố mà Event Store không ghi |
| D-P16 | §9 Admin | `GET /admin/orphan-resources` "quét theo tag" | Liệt kê theo SỔ (`ORPHAN_SUSPECTED`) kèm USD/giờ, và trả `cloudScanned: false` | Quét tag cần credential thật và gọi cloud; danh sách rỗng mà không nói điều đó trông như "không có gì sót" |
| D-P17 | §8.1, §10.5 bước 2 | `PUT /cloud {provider, credentialMode, payload}` tự validate và trả 422 khi thiếu quyền | `PUT /cloud {mode, provider, region, credential}` CHỈ lưu (mã hoá); `POST /cloud/validate` và `/cloud/preflight` là hai bước riêng; `GET /cloud/setup` trả khối lệnh điền sẵn (trust policy kèm ExternalId, lệnh gcloud/az với issuer và subject) có nút sao chép; MAINTAINER xem, OWNER lưu và kiểm | Khách thường phải sửa quyền bên cloud rồi kiểm lại: tách lưu khỏi kiểm để không bắt họ nhập lại bí mật. `region` là một phần của cấu hình vì mỗi adapter phục vụ một region (Plan #26 P6). Lỗi định dạng kiểm ngay ở trang bằng CHÍNH schema của máy chủ (`@udp/shared-types/cloud-api`), nên bí mật sai định dạng không rời trình duyệt |
| D-P18 | §8.1, §8.2, §9 Domain | Tham số `:domainId` (sơ đồ §8.6) lẫn `:type` (§9); `PUT /capability-preferences` riêng; `DomainValidationResponse` có `rebindPlan`; PUT cho mọi trạng thái project, 202 {jobId} | `:type` (UNIQUE với project); `preferences` đi CÙNG body `PUT /domains` (trạng thái đích cả tập, khoá `domain_set_version` có điều kiện trong transaction); không `rebindPlan`; PUT cho project DRAFT hoặc ERROR lưu thẳng (PENDING); project ACTIVE ⇒ 202 kèm job `DOMAIN_APPLY` (Plan #30, bảng giữ cấu hình ĐANG chạy tới khi áp xong); đang triển khai ⇒ 409 `domains-need-apply-job`; form cấu hình dựng từ `configSchema` của adapter (`configFields`); `GET …/drift` chỉ ĐỌC | Hai endpoint cùng sửa trạng thái đích là hai cửa sổ đua với cùng một khoá. `rebindPlan` chỉ có nghĩa khi đã có binding, tức sau job `DOMAIN_APPLY` — thứ chưa có hàng đợi; áp cho project đã triển khai và hai route Day-2 POST đến ở Plan #30 cùng hàng đợi, không bao giờ là route trả 202 mà không có gì thực thi |
| D-P19 | §8.1, §9 Provisioning | `boss.send()` trong CÙNG transaction qua `fromPrisma(tx)`; `POST /jobs/:jobId/retry` riêng; SSE `{state, currentStep, resources[], progressLog[]}` | Hàng `ProvisioningJob` QUEUED là outbox, gửi pg-boss SAU commit với `id` = id hàng, đối soát gửi lại hàng mất job; chạy lại = `POST /provision` khi project ERROR: transaction tạo job ĐÓNG chu kỳ sổ của lượt trước (hàng `DELETED` xoá khỏi bảng, danh sách vào `audit_logs`), còn hàng `ORPHAN_SUSPECTED` thì chặn (`orphans-pending`); project sang PROVISIONING ngay trong transaction tạo job; SSE gửi ảnh chụp = CHÍNH body `GET /jobs/:jobId` (đọc DB mỗi giây, heartbeat 15 giây, đóng ở trạng thái cuối), Portal chỉ `invalidateQueries`; hủy sạch ⇒ project về DRAFT | `send()` qua `udp_s1` cần GRANT trên schema pg-boss tự tạo LÚC CHẠY, sau mọi migration (Plan #28 QĐ-1). Retry riêng lặp đúng đường provision. `DELETED` là trạng thái cuối và là đáy hội tụ của I31, nên lượt mới không mở một cạnh `DELETED → CREATING` mà nhường khoá tất định bằng cách chuyển hàng cũ sang bảng append-only. Rời DRAFT trong transaction là để domain và quota không đổi giữa lúc xác nhận chi phí và lúc worker nhận việc. Không có bảng `progressLog`: worker và request có thể ở hai tiến trình, nên nguồn duy nhất là database |
| D-P20 | §8.1, §9 `DELETE /projects/:id`, §3.1 `jobs/` | `teardown.job.ts`, `project-ttl.job.ts` riêng; trạng thái job theo từng luồng | MỘT hàng `udp-jobs` cho mọi `ProvisioningJob`, worker rẽ theo `job_type`; TEARDOWN dùng lại `QUEUED → COMPENSATING → DONE \| COMPENSATION_FAILED`; xoá khi PROVISION còn chạy ⇒ hủy nó (bù trừ chính là teardown), không job thứ hai; worker không bao giờ ghi trạng thái cho project đã xoá mềm; ba lịch `project-ttl` (1 giờ), `orphan-scan` (10 phút), `drift-scan` (6 giờ) trên `boss.schedule` | Một hàng, một đối soát, một lease thay vì ba cơ chế. Enum trạng thái không cần migration. Hai job cùng dọn một project là tranh nhau tài nguyên. Mốc cảnh báo TTL nhớ bằng audit append-only, không thêm cột |
| D-P32 | §9 Project, §10.14 | "SSE `flag_changed`" làm mới Flag List/Detail mà không nói luồng nào mang nó tới Portal (luồng SDK của S2 cần SDK key); `GET /flags` có `limit/offset` nhưng không nói Portal biết tổng bằng cách nào; `GET /projects` không phân trang | `GET /projects/:id/stream` của S1 (cookie phiên): một hub mỗi tiến trình đọc `config_version` của MỌI project đang có luồng mở trong một câu mỗi giây (như SSE job của D-P19), phát `flag_changed` cho env tiến version; `total` theo cùng bộ lọc cho `GET /flags` và `GET /projects`, `isEnabled` để đếm; Portal không xin quá 50 hàng | LISTEN cần một kết nối session riêng bằng `udp_s1` — thêm một biến môi trường bắt buộc cho mọi triển khai, trong khi một giây là đủ với người nhìn Portal. Một câu cho mọi project giữ chi phí không tăng theo số luồng. Thiếu tổng thì Portal hoặc tải hết để đếm, hoặc không vẽ được điều hướng trang |
| D-P37 | §15.1 hàng "Cloud thật", §15.2 `make cloud-up`/`cloud-down`, §13.5 "build image" | Cluster EKS/GKE/AKS bật theo phiên, script dựng/huỷ cloud; image build trong CI mà không nói chạy image bằng gì | [v4.11, Plan #49] Không dựng hạ tầng cloud nào; bản triển khai là `kind` ở máy và trong runner CI (`deploy/`); image chạy mã nguồn bằng `tsx`; cấu hình cụm kiểm bằng schema env | Yêu cầu cứng của người dùng: chi phí hạ tầng đúng 0. Bundle làm vỡ registry adapter khám phá bằng `import()` động; `tsx` là đúng đường mã mà dev và bộ test đã chạy |
| D-P38 | §13.5 sơ đồ CI, §13.3 I28, §14.1 E9 | Cổng I28 fail build ở MỌI commit thêm adapter; E9 đo CPU/RAM khi rỗi và khi tải "100 rollout đồng thời, 1 000 SDK SSE"; E2E rút gọn với một cloud giả lập qua LocalStack | [v4.11, Plan #50] Cổng I28 áp từ commit đưa module cổng vào (commit trước đó được liệt kê, không chặn — E1 đo chúng từ git); E9 đo hai pha (rỗi, 1 000 SSE) qua Summary API của kubelet trên cụm kind của CI, làn đêm; E2E rút gọn chạy trên cụm kind (Portal, API qua proxy, khoá CLIENT, OFREP, lan truyền qua SSE, Prometheus), không LocalStack | 11 commit thêm adapter theo lô trước Plan #50 sửa cả lớp nền trong cùng commit — một cổng viết sau mà chặn chúng là chặn lịch sử, không bảo vệ gì. 100 rollout đồng thời cần ≥ 34 environment có workload (trần 3 flag track mỗi env, §6.6), quá sức runner miễn phí. LocalStack và adapter contract test trên cluster thật là các mục có sẵn của sổ nợ (`I31-localstack`, `I32-cluster`) |
| D-P39 | §12.2 hàng `udp-traffic`, §9 `POST /internal/clusters/:clusterId/token`, ADR-06 | `udp-traffic` có subresource `rollouts/promote`/`abort`/`retry`; route token phân biệt bên gọi bằng TokenReview và cấp đúng SA của bên đó; `:clusterId` là id cluster | [v4.11, Plan #51] `udp-traffic` có `rollouts/status: patch` (và vẫn KHÔNG `patch` spec); `udp-workload` thêm `analysistemplates`, `canaries`; route cấp CHỈ `traffic`, `:clusterId` là id project; S1 và S3 dùng chung `@udp/cluster-access` | CRD của Argo Rollouts không có subresource promote/abort/retry — `kubectl argo rollouts` patch `status`; RBAC cũ làm S3 không promote được trên cụm thật. Xác thực nội bộ là bí mật dùng chung (§16) nên S1 không phân biệt được S2 với S3: giữ luật "S3 chỉ lấy `traffic`" bằng cấu trúc — không ai lấy được SA khác. UDP không có bảng cluster; mỗi project BYOC có đúng một cluster. **[v4.12, Plan #67]** Service 1 nay biết bên gọi bằng `TokenReview` (D-P59), nhưng route vẫn chỉ cấp `traffic` - chưa có bên gọi thứ hai cần SA khác |
| D-P40 | ADR-01 "Service 3 sinh CR", §7.3, §9 SERVICE_LEVEL | Service 3 sinh Rollout/Canary CR và điều khiển nó; tool SERVICE_LEVEL không nói lấy từ đâu; không nói deploy thường tương tác thế nào với CR của session | [v4.11, Plan #51] Service 1 ghi SPEC (strategy + image trong một merge patch; Canary rồi image của Deployment), Service 3 chỉ ghi `rollouts/status` và route header; tool từ binding `traffic.control` của environment; strategy dựng từ bản gốc lưu ở `udp.io/previous-strategy`; Luồng 3 từ chối deploy khi workload có session sống và trả strategy về bản gốc sau session; Flagger udp-driven qua gate của Service 3 chỉ đọc database | §12.2 không cho `udp-traffic` sửa spec (I25) — "S3 sinh CR" không thực hiện được mà không phá chính bất biến ADR-01 dựa vào. Strategy `pause: {}` của một session udp-driven sẽ treo vĩnh viễn lần deploy kế tiếp nếu không ai trả nó về. Gate chỉ đọc giữ đúng một control loop |
| D-P41 | §15.1 ba môi trường, §15.3, §13.5 | UDP chạy ở Local (kind), CI và Cloud thật bật theo phiên; không có nơi chạy công khai lâu dài, không có bước deploy trong CI | [v4.11, Plan #52] Thêm hàng "Máy công khai": máy ảo Oracle Cloud Always Free (A1 arm64) + k3s một node, CÙNG base Kustomize với kind (overlay `vm`), PostgreSQL trong cụm, Traefik + cert-manager, một host với đúng bề mặt công khai của §9, image build trên máy theo tag commit, sao lưu hằng ngày ra Object Storage Always Free; workflow `Deploy` sau CI xanh; job `vm` diễn tập chính các script đó trên runner | Người dùng: hạ tầng không chạy trên máy của họ và đúng 0 đồng. Ba service chạy liên tục nên máy ảo chạy nguyên thiết kế — Vercel/Lambda đòi viết lại serverless, Lambda chỉ 0 đồng trong 6 tháng. Supabase free đã dùng hết hai project (dev, CI). Chạy trên máy thật đã đo 07/12/2026 và ĐẠT (sổ nợ `vm-azure-real`, `docs/measurements/raw/vm-azure-real-20261207-1902.json`). [06/12/2026] Máy thật chuyển sang Azure B2s_v2 bằng tín dụng tặng (Oracle A1 canh suất nhiều tháng không lấy được máy); image build trên runner → GHCR, máy kéo theo digest, GHCR không tới được thì build tại chỗ; sao lưu Azure Blob bằng SAS chỉ tạo/ghi — chi phí thực tế 0 trong tín dụng, không còn 0 do cấu trúc. [07/12/2026] Lượt đo thật chạy ở koreacentral (eastasia bị chính sách vùng của subscription chặn, southeastasia B2s hết suất): chứng chỉ Let's Encrypt production đúng host, `imageID` khớp digest GHCR 5/5, sao lưu/khôi phục khứ hồi qua SAS Blob thật, chi phí tín dụng ≈ 4,23 USD theo giá lẻ × thời gian chạy (Consumption API không trả số dùng, CostManagement trả 429) và hoá đơn thật 0; budget alert `udp-vm-budget` đã tạo, xoá resource group sau duyệt gộp PR ghi sổ |
| D-P42 | §10.3, §10.11 | Khu `/admin` là bốn bảng dữ liệu trong cùng khung với Portal, lối vào là một mục giữa menu project; "Hệ thống" chỉ có bốn dòng up/down | [v4.11, Plan #53] Hai khung trong MỘT ứng dụng (`Shell` chung): Portal và Bảng điều khiển nền tảng (token `--console-*`); lối vào ở menu tài khoản; `/admin/overview` + `GET /admin/overview` (database) và `GET /admin/platform` (cụm chạy UDP, ServiceAccount CHỈ-ĐỌC: get/list nodes và nodes.metrics.k8s.io, CronJob, Job; get PVC, Certificate; không secret, không exec); danh sách quản trị có `offset` + `total` | Chủ nền tảng cần biết nền tảng có khoẻ và có còn 0 đồng (hạn mức A1, sao lưu, chứng chỉ, tài nguyên mồ côi) mà không SSH vào máy. Tách hai bản build là nhân đôi auth và CSRF mà không được gì. Mỗi tín hiệu độc lập và `unavailable` kèm lý do: không bao giờ đoán |
| D-P43 | §10.6 Cloud badge, DomainHealthGrid; §5.3 | Hai thành phần của Tổng quan chưa làm; thứ tự deploy chỉ in dạng chữ ở màn xem trước | [v4.11, Plan #53] `GET /projects/:id/architecture` ghép từ dữ liệu đã có (credential, `clusterAccess`, `provisioned_resources`, `deployment_events`, domain đang bật) — không bảng mới; cạnh từ hàm thuần `capabilityEdges(adapters, chosen)` cạnh `validateAndOrder`, bậc là chỉ số trong `order`; trang Kiến trúc, thẻ Cloud, lưới sức khoẻ, sơ đồ thu nhỏ đọc cùng API | Một đồ thị vừa chặn cấu hình sai vừa được vẽ ra: cạnh là CHÍNH quan hệ `chosen` (kể cả `anyOf` và preference), không một danh sách tay có thể trôi khỏi resolver. Workload lấy từ Event Store vì §2.2 không có bảng workload |
| D-P44 | §7.4, §10.9, §5.4 `MetricsProvider` | Số rời rạc: canary, DORA, lượt đánh giá; không chuỗi thời gian nào của thứ đang chạy | [v4.11, Plan #53] `MetricsSeriesProvider extends MetricsProvider` với `series(kind, target, {rangeSec, stepSec})` (Prometheus `query_range` với CHÍNH khuôn §7.4; Datadog, New Relic, Dynatrace qua API chuỗi của từng nhà; điểm rỗng là `null`); `GET /metrics/red` đi qua binding `metrics.query` như gate canary; `console` chỉ cách mở công cụ (port-forward cho Grafana trong cụm) | Interface tách: Service 3 chỉ cần `snapshot`, bắt nó hiện thực `series` là ép một hàm không bao giờ gọi. Grafana của tenant không có địa chỉ công khai và UDP cố ý không mở (§12.2), nên lệnh port-forward thay cho một link hỏng. Đã chạy trên cụm thật (03/12/2026, `raw/cluster-m1-20261203-0625.json`: ba chuỗi RED khớp PromQL tay 61/61 điểm, `maxAbsDiff` 0); phần SaaS: sổ nợ `monitoring-saas-real` |
| D-P45 | §13 Testing, §10.15 D-P1 | Portal kiểm bằng jsdom; không phép kiểm nào chạy layout thật | [v4.11, Plan #53] Bản xem thử (`apps/portal/demo`, lớp giả lập trong trang, dữ liệu tất định: 130 người dùng, 24 project trên ba cloud) và job CI `portal-demo`: Playwright qua 34 màn ở 1440×900 và 375×812 — không lỗi console, không tràn ngang, một `main`, một `h1`, không 404, không "...", mỗi màn có phần chính; ảnh chụp là artifact; máy dev chạy bằng Edge sẵn có | jsdom không có layout: một phép "không tràn ngang" trong jsdom xanh với mọi layout. Cổng này trả mục nợ `portal-responsive` và ngay lần đầu bắt hai lỗi mà jsdom không thể thấy (lớp cạnh không vẽ vì đo trước khi ref của khung cha được gắn; trang đăng nhập thiếu `main`). Không so pixel: font khác máy làm đỏ giả |
| D-P46 | §10.1, §10.10 (không nói ngôn ngữ) | Portal một ngôn ngữ, chữ viết thẳng trong component (~1 500 chuỗi) | [v4.11, Plan #54] Hai ngôn ngữ bằng một tầng tự viết (`src/i18n`): `defineMessages({ vi, en })` với `en: NoInfer<V>`, `useMessages`/`messagesOf`, `count`/`plural` cho số nhiều tiếng Anh; `lib/format` theo ngôn ngữ đang chọn; bốn luật design-lint (không chữ có dấu, không chữ JSX, không `aria-label`/`title`/`placeholder` viết thẳng ngoài messages; bản `en` không còn chữ tiếng Việt); I37 kéo tới cả những câu mà máy chủ và Portal dùng chung — `serviceLevelIssueOf`, `canaryPairOf` và đường mở công cụ giám sát trả MÃ (`app`), Portal đặt chữ | Khoá chuỗi kiểu `t("flags.title")` không kiểm được bằng kiểu nếu không sinh mã, tham số nội suy không kiểm được; một tầng hai tệp cho kiểu chặt hơn một thư viện 40 KB. Chữ là mã của giao diện, sống cạnh component. Luật lint là thứ giữ cho màn thứ một trăm không lọt một câu tiếng Việt khi người dùng chọn English |
| D-P47 | §10.1 dark mode, DESIGN.md §7 | Nút đổi sáng/tối hai trạng thái; chọn tay một lần là mất "theo hệ điều hành"; không phép kiểm nào mở màn nào ở chế độ tối | [v4.11, Plan #54] Ba lựa chọn Sáng/Tối/Theo hệ thống; "Theo hệ thống" nghe `prefers-color-scheme` lúc đang mở trang; cổng `portal-demo` thêm lượt tối (máy tính, điện thoại) và lượt tiếng Anh, mỗi màn đo tương phản chữ WCAG AA bằng axe-core; `--ink-3` sửa ở nguồn (52% sáng, 67% tối) | Tương phản là thứ quyết định một giao diện tối dùng được, và mắt không đo được nó trên 34 màn × 5 lượt. Lượt đầu của phép đo tìm đúng MỘT gốc cho hơn 1 000 chỗ thiếu tương phản (chữ phụ 3.5–4.3:1 ở cả hai chế độ) |
| D-P48 | §2.2 ma trận quyền, §9 Members ("mời theo email"), §16 | Thêm thành viên chỉ khi người đó ĐÃ có tài khoản (404 nếu chưa); không có đơn vị nào lớn hơn một người — nhóm 10 người làm 5 project là 50 lần thêm tay | [v4.11, Plan #55] (1) **Lời mời bằng đường dẫn**: OWNER tạo lời mời (email + vai ≠ OWNER), máy chủ trả token `udp_inv_…` MỘT lần và chỉ giữ SHA-256; hạn 7 ngày, dùng một lần, thu hồi được, mời lại là thu hồi lời cũ; nhận chỉ khi email tài khoản trùng; sai/hết hạn/đã dùng/thu hồi cùng 404; token đi trong THÂN request (`/invitations/lookup`, `/accept`) và trong FRAGMENT của đường dẫn Portal. (2) **Nhóm** (`teams`, `team_members` OWNER/MEMBER) và **quyền của nhóm trên project** (`project_team_grants`, CHECK ≠ OWNER, người cấp phải thuộc nhóm). (3) **Vai hiệu lực** = vai cao nhất giữa thành viên trực tiếp và các nhóm; một chỗ tính (`core/access/project-access.ts`) cho middleware, danh sách project, trang chủ, SSE; không cache. (4) Guard `requireTeamRole` + lint `team-route-guard` cho `/teams/:teamId/*` | Gửi mail tự động đòi một dịch vụ mail — tài khoản có thể tính tiền và một bí mật SMTP phải giữ — trái yêu cầu cứng chi phí 0; đường dẫn chép được chạy ngay qua mọi kênh người mời đã có. Đường dẫn trong fragment + token trong thân request là cách duy nhất để token không vào log truy cập, log proxy, header Referer hay `?redirectTo=`. Tính vai ở một chỗ là thứ giữ cho "vào được project" và "vai gì" không lệch nhau giữa hai màn |
| D-P49 | §14 (kết quả chỉ ở dạng chữ), §10.11 | Kết quả đo nằm trong tệp JSON và README; không màn hình nào cho thấy phép đo nào đã có số, số nào còn nợ, và con số đến từ đâu; E7 chỉ in ra console; DORA chỉ có theo từng project | [v4.11, Plan #56] Trang **Bằng chứng** trong Bảng điều khiển: số tĩnh đọc THẲNG từ `docs/measurements/raw/*.json` lúc build (chunk riêng) qua schema chung `@udp/shared-types/measurements` mà cả harness lẫn trang dùng; E7 ghi tệp thô như mọi phép đo; E10 sống qua `GET /admin/evidence/dora` (cùng `computeDora`); nguồn + tải tệp thô/CSV trên mọi thẻ; sổ thí nghiệm là mã, một phép kiểm giữ nó khớp bảng §14, thư mục tệp thô và sổ nợ | Bằng chứng cho luận văn phải kiểm lại được: một biểu đồ không nói nó đến từ commit nào, đo trên cây sạch hay không, ở hình học mạng nào thì chỉ là hình minh hoạ. Đọc tệp lúc build nghĩa là bản Portal của commit X hiện đúng bằng chứng của commit X, không cần máy chủ giữ tệp và chi phí 0. Trạng thái suy ra (không khai tay) và hiện cả ô KHÔNG ĐẠT (danh sách flag 839 ms so với ngưỡng 500 ms), cả đóng góp chưa đủ hai phép đo — đúng cam kết "công bố cả những ô thua" của §14 |
| D-P50 | §10.6 Kiến trúc, §10.11 | Trang Kiến trúc chỉ có sơ đồ lồng nhau theo chứa đựng (cloud ⊃ mạng ⊃ cluster ⊃ công cụ theo bậc): không trả lời "hệ thống phục vụ ai, yêu cầu chảy qua đâu, dữ liệu nằm đâu"; Bảng điều khiển không có sơ đồ của chính UDP | [v4.11, Plan #57] (1) Trang Kiến trúc hai góc nhìn, **Tổng quan hệ thống** mặc định: bố cục C4 CỐ ĐỊNH theo vai trò của domain, cạnh vai trò nối qua domain chưa bật (`system-model.ts`, thuần), bốn con số với deploy 14 ngày và RED của production; sơ đồ cũ giữ nguyên ở `?view=infra`. (2) `architecture.deploys` từ CÙNG `dailyOutcomes` của E10; một định nghĩa cửa sổ ngày UTC (`utcDayWindow`) cho E10, trang chủ và Kiến trúc; gộp nhiều env thì một deployment là cặp (env, `deployment_id`) như Deployment Frequency của §2.2. (3) **Kiến trúc nền tảng** `/admin/architecture` từ ba route sẵn có, cạnh theo lời gọi có thật trong mã. (4) Không thư viện đồ thị: CSS grid + `LinkLayer` đo sau layout, nhãn trên lớp riêng, bản bảng thay thế | Hai sơ đồ đã duyệt có bố cục cố định dưới 30 nút; React Flow + ELK (~490 KB) chỉ đáng khi bố cục tự do — góc "Theo domain" chưa được duyệt. Cạnh vai trò ghi rõ là vai trò, không giả làm lưu lượng đo được; cạnh nền tảng đối chiếu với mã (bản mẫu từng vẽ S3 đọc Prometheus — sai, S1 mới đọc, D-P30). Chi phí 0: một trường trong response sẵn có, còn lại là Portal |
| D-P51 | §10.3–§10.11, §10.10 Shared, §7.4 lý do quyết định | Màn được mô tả theo dữ liệu nó hiện, không theo người dùng lần đầu: không nói người mới làm gì trước; thuật ngữ (canary, drift, segment, OFREP, BYOC…) không giải thích; menu project và Bảng điều khiển là danh sách phẳng; danh sách quản trị là ngõ cụt; lý do quyết định rollout là câu tiếng Việt do Service 3 viết sẵn | [v4.12, Plan #58 + Plan #60 H1–H8] 41 mục UX-1…UX-41 (`docs/plans/plan58-de-xuat-ux.md`): (1) trạng thái nói đúng — flag nháp là "Nháp, chưa phục vụ", sức khoẻ project tách khỏi trạng thái vòng đời, dải quyết định rollout theo đúng quyết định; (2) lần đầu dùng — trang chủ người mới với ba bước, thẻ **Bắt đầu** tự đánh dấu, hướng dẫn cài SDK ngay sau khi tạo key, wizard có thanh bước và Quay lại, domain có câu giải thích và gói khuyến nghị; (3) bảng thuật ngữ vi/en một khái niệm một từ, chú giải bấm được, nút Trợ giúp cùng một chỗ trên mọi trang; (4) menu nhóm theo việc, dải **Cần xử lý** đầu Tổng quan quản trị, Ctrl K ở cả hai portal (một `CommandPalette` chung, mỗi portal khai nguồn mục), tiêu đề thẻ trình duyệt theo màn; (5) danh sách quản trị mở được panel chỉ-đọc, lọc và sắp xếp ở MÁY CHỦ (`/admin/users?platformRole=&order=`, `/admin/projects?search=&order=`, mỗi project kèm `latestProblemJob` bằng một truy vấn `DISTINCT ON`), nhật ký audit gọi tên (Service 2 ghi `flagKey`); (6) trợ năng — giữ focus trong menu và panel, lỗi gắn ô, phím tắt một phím tắt được, cổng Playwright bật ĐỦ luật axe WCAG 2.2 AA; (7) `Decision.detail` có mã + số (`NO_DATA`, `WARMING_UP`, `SETTLING`, `WITHIN_THRESHOLDS`, `BREACH` kèm nguyên nhân, `MANUAL_ONLY`), lưu ở `last_decision` và `rollout_events.reason_detail`; Portal viết câu theo ngôn ngữ, `reason` giữ làm nhật ký máy chủ và lý do gửi Service 2 | Bản đầu miễn phí và tự phục vụ: không ai hướng dẫn người mới, nên màn phải tự nói việc tiếp theo. Mức nghiêm trọng theo thang NN/g, đối chiếu từng điều với mã trên 42 màn × 5 lượt chụp. Lọc ở Portal trên trang đầu của danh sách là sai khi danh sách dài; mã lý do là quy tắc I37 (máy chủ trả mã, Portal dịch) áp vào chỗ cuối cùng còn câu tiếng Việt cố định. Không thư viện mới, không chi phí |
| D-P52 | §10.3 (`/` chuyển thẳng tới `/login`), §10.4 | Người lạ mở địa chỉ gốc bị chuyển tới form đăng nhập: không biết UDP làm gì, chạy ở đâu, có tốn tiền không; SPA trống với máy tìm kiếm và agent | [v4.12, Plan #59 + Plan #60 QĐ-9, QĐ-10] `/` là **trang giới thiệu** cho khách (chunk lười, người dùng app không tải); người đã đăng nhập vẫn vào thẳng `/app/home`. Nội dung chỉ dùng số đếm được trong mã (16 domain, 72 công cụ — test đối chiếu catalog golden của Service 1; trần an toàn từ `DEFAULT_RESOURCE_QUOTA`), ảnh chụp thật của Portal (`demo:shots`, `<picture>` theo giao diện hệ thống), nhật ký thay đổi có ngày lấy từ lịch sử plan. Build thêm một lượt SSR của Vite (`src/prerender/entry.tsx`) và `scripts/prerender.mjs`: `dist/index.html` là trang ĐÃ VẼ (tiếng Việt) kèm `title`, `meta description`, Open Graph, CSS và `modulepreload` của chunk trang; `dist/app.html` là vỏ SPA; nginx `location = /` ⇒ `index.html`, mọi đường khác ⇒ `app.html`. Sinh luôn `llms.txt` (khuôn llmstxt.org) và `index.md` từ CHÍNH chữ của trang | Sản phẩm thương mại cần một trang nói nó là gì trước khi xin email. Dựng sẵn lúc build là 0 đồng và không thêm máy chủ Node (SSR lúc chạy thì cần); một nguồn chữ cho trang, HTML dựng sẵn và bản Markdown nên ba bản không lệch nhau. Luật trung thực: không lời chứng thực, không logo khách, không số bịa |
| D-P53 | §10.4 Auth Flow, §2.2 `User`, §9 Auth | Chỉ có đăng ký và đăng nhập bằng mật khẩu; không điều khoản, không đồng ý; quên mật khẩu là mất tài khoản; không đăng nhập bằng GitHub | [v4.12, Plan #60 QĐ-6, QĐ-7, QĐ-8] (1) Trang công khai `/terms`, `/privacy` viết đúng những gì hệ thống làm; đăng ký phải tích ô đồng ý (không tích sẵn), Service 1 nhận `acceptTerms: true` và lưu `terms_version`, `terms_accepted_at`. (2) **Quên mật khẩu**: `POST /auth/password/forgot` luôn 202, token 32 byte lưu SHA-256, 30 phút, một lần, link ở fragment (`/reset-password#…`); `POST /auth/password/reset` đặt mật khẩu và thu hồi mọi phiên; thư qua SMTP (`SMTP_URL`, `MAIL_FROM`). (3) **GitHub OAuth**: `state` ký HMAC trong cookie httpOnly 10 phút; chỉ dùng email chính ĐÃ XÁC MINH; email đã có tài khoản mật khẩu thì KHÔNG tự liên kết; người mới qua GitHub phải đồng ý điều khoản ở trang đăng ký; bảng `user_identities`, `password_hash` NULL được. (4) `GET /auth/options` cho Portal biết tính năng nào đã cấu hình: thiếu SMTP hay thiếu `GITHUB_CLIENT_ID/SECRET` thì link và nút ẩn, không có nút bấm vào lỗi | Nghị định 13/2023/NĐ-CP: im lặng không phải đồng ý. Không lộ email nào có tài khoản (forgot luôn 202). Tự liên kết theo email mở đường chiếm tài khoản đặt trước vì UDP chưa xác minh email lúc đăng ký. SMTP (gói miễn phí của Brevo, Resend…) và OAuth App của GitHub đều 0 đồng. Hai trang pháp lý CẦN luật sư đọc trước khi mở công khai (sổ nợ `legal-review`) |
| D-P54 | §5.5, §8.3, §8.6, §11, §12.2, §16 | Pipeline sinh ra không đăng nhập registry ở cả sáu CI; Jenkins gọi Docker trên pod không có Docker và chạy agent ở `udp-system`; Tekton gọi Task kaniko không tồn tại; Drone dùng kaniko đã lưu trữ; Golden Path chỉ có Dockerfile Node.js/Python; deploy theo tag (đẩy đè được); image công cụ theo tag trần | [v4.12, Plan #61 61a–61c] (1) Chiến lược chọn lúc chạy: Dockerfile ⇒ BuildKit, không có ⇒ Buildpacks Paketo; CI trong cluster build ở namespace `udp-build` (SA tự xin token, không Docker daemon, không kaniko). (2) Đăng nhập registry: JWT OIDC của CI (GitHub/GitLab/CircleCI, TokenRequest trong cluster) đổi lấy mật khẩu ngắn hạn qua CLI của cloud — danh tính build do script chủ tài khoản chạy một lần, UDP chỉ lưu MÃ định danh không bí mật; registry khác dùng secret của CI. (3) Deploy theo `repo:commit@sha256:digest`. (4) Ghim một chỗ: `BUILD_TOOLCHAIN`, `TEST_IMAGES`, `STEP_IMAGES` (bước của domain khác: chọn phiên bản, UDP đổi thành digest; bản ngoài bảng phải ghi kèm digest); `toolchain:check` theo tuần. (5) Cài đặt build của project, bước test theo ngôn ngữ, mục Đóng gói trên Portal. (6) Rebase theo lịch do Service 1 quyết (không đè rollback). (7) SBOM + provenance ở đường Dockerfile, SBOM sẵn có ở Buildpacks. (8) [61d-1] Ký image bằng khoá KMS ở cloud của project sau bước quét; cổng deploy của Service 1: image của đúng repository (mọi project), chữ ký đúng khoá/commit/nhánh/độ mới, bắt buộc tự bật ở chữ ký hợp lệ đầu tiên. **(9) [61d-2a, 61d-2b]** Trusted Deploy: lời báo của pipeline mang token OIDC của CHÍNH lượt chạy CI ở cả sáu CI, kiểm chữ ký nơi phát (ba CI SaaS qua JWKS của nhà cung cấp; ba CI trong cụm qua khoá đọc tại `/openid/v1/jwks` của chính cụm project — I42, không thêm quyền nào vào §12.2), và token dùng ĐÚNG MỘT LẦN do database cưỡng chế (I41). **(10) [61d-3a, 61d-3b]** Kyverno lên chart 3.9.1 (adapter 2.0.0) với `policyType` ghim tường minh và miễn trừ bằng `vpolExclude`; `DomainAdapter.restoreTo?` làm nửa "hạ về" của §8.6 có hiệu lực lần đầu; project đã bật ký nhận một `ImageValidatingPolicy` (`policies.kyverno.io/v1beta1`) kiểm chữ ký lúc tạo pod ở chế độ **Audit**, đi vào cụm bằng `customPolicies` của chart nên không RBAC mới và không bootstrap lại. **(11) [61d-3c]** Toạ độ chart Helm của 71 chart thành MỘT bảng dữ liệu (`HELM_CHART_PINS`) được canh hằng tuần bằng ba luật (ghim tồn tại, cùng hình dạng, repo sống); cổng F3 cưỡng chế "đổi ghim chart ⇒ bump `adapter_version` + `upgradesFrom`"; và `--fix` soạn sẵn bản vá cho ghim dữ liệu thuần (năm nhóm bị loại tường minh) | Buildpacks đóng gói được ứng dụng không có Dockerfile mà không hạ cấp ứng dụng có Dockerfile; OIDC thay khoá dài hạn ở mọi CI có thể; digest loại bỏ đẩy đè tag (sự cố Trivy 03/2026). Chi phí UDP 0 — build chạy ở CI của khách |
| D-P55 | §3.1, §13.3 (I35), §13.5, §15.1, §16, D-P37 | Lượt CI đầu tiên trên GitHub (PR #1) đỏ bốn job: công cụ của CI nạp cấu hình runtime của service; clone nông; trần 40 phút cho một bộ test ~64 phút; `pnpm … up` là `pnpm update`; biến service link của kubelet trùng khoá cổng; lượt đêm huỷ lượt push-main | [v4.12, Plan #63] (1) Entry mà CI chạy ngoài service đi qua subpath thuần; cổng `ci-entry-purity` đo đồ thị import (esbuild), đỏ cả khi đồ thị có `import()` không literal. (2) Job `test` `fetch-depth: 0`; cổng thứ tự và I35 tự đỏ trên clone nông. (3) Trần 90 phút theo số đo. (4) `kind-up`/`kind-down`; cổng dò tên script bằng chính pnpm ghim, qua script đánh dấu. (5) `enableServiceLinks: false` ở mọi pod; `effectiveEnv` theo `pkg/kubelet`. (6) Concurrency có `event_name`, chỉ huỷ lượt PR. (7) Runner `ubuntu-24.04`, trừ hai job diễn tập pipeline khách (theo `GITHUB_ACTIONS_RUNNER`). (8) README và §3.1 đủ mọi package, có cổng | Mỗi gốc lỗi là một loại, không một chỗ: phép quét cùng loại tìm thêm bốn entry, một bất biến xanh giả và một rủi ro concurrency chưa lộ. Cổng nào cũng có đối chứng dương để không xanh vì mù. Câu của §15.1 (D-P37) "cấu hình service từ chối là test đỏ, không phải pod crash" sai cho tới đợt này |
| D-P56 | §1.2, §2.2, §3.1, §5.3, §10, §12.1 (T15), §13.3 (I29), §13.5, §14 (E1), §15, §16 | Lượt CI #46 của PR #1 đỏ bốn job (Plan #64 64a-64d); sau khi sửa, lộ thêm hai lỗi: database dùng-một-lần có catalog rỗng vì seed bỏ bước đồng bộ còn job migrate thì không chạy ở đó; test sao lưu của máy ảo tự khoá chết vì `spawnSync` đứng yên bồn nhận HTTP trong cùng tiến trình. Đọc lại đường ghi catalog cho thấy thiết kế mô tả một cơ chế (registry đồng bộ lúc khởi động) chưa từng có trong mã | [v4.12, Plan #64] (1) Seed gọi `syncDomainCatalog` với cùng bản khai — một hàm, hai chỗ gọi, cùng owner; cổng `catalog-seeded.test.ts`. (2) `runAsync` và `pinnedKubectlAsync`; test sao lưu chờ bất đồng bộ; bồn nhận `closeAllConnections` và từ chối URL thiếu cổng; cổng `shell.test.ts` đỏ sạch (con tự có hạn) với chờ đồng bộ. (3) C2 nói thật: domain mới = 1 file, đường rò thứ mười một. (4) I29 viết lại theo mã, chiều ngược thành giới hạn. (5) T15 cho đường service → PostgreSQL; plaintext trong mạng pod của máy công khai thành giới hạn có điều kiện gỡ | Hai lỗi mới đều là "bước cần có nằm ở một đường, thiếu ở đường khác" và "chờ đồng bộ trong tiến trình còn phải phục vụ": sửa một chỗ cho mọi đường seed thay vì thêm bước vào từng script. Lệch C2 có từ 24-25/09/2026; con số được nói ra thay vì làm tròn |
| D-P57 | §3.1, §9, §12.1 (T12, T15), §12.2, §13.5, §15.1, §16 | Plan #64 để postgres kèm cụm chạy plaintext với điều kiện "NetworkPolicy chỉ cho ba service và hai job tới 5432", nhưng cụm không có NetworkPolicy nào; T12 và §9 hứa NetworkPolicy cho cổng nội bộ và `TokenReview`, mã không có cả hai; hàng §16 của I29 nói Portal vẫn cho bật domain không còn adapter, trong khi `resolveTarget` trả 422 | [v4.12, Plan #65] (1) NetworkPolicy `postgres-clients` trong base: chỉ Ingress, một peer `podSelector` (không `namespaceSelector`, không `ipBlock`) với năm nhãn `app.kubernetes.io/name`, cổng TCP 5432. (2) Cổng manifest trên cả hai overlay: đúng một policy chọn pod postgres (chúng cộng dồn), hình dạng so bằng `toStrictEqual`, selector và cổng lấy từ StatefulSet thật, danh sách client dựng từ chuỗi kết nối trong manifest đã dựng và lệch hai chiều thì đỏ; đối chứng của chính cổng. (3) E2E của kind và máy ảo: tới ClusterIP, kẹp dương - âm nhãn - âm namespace - dương, lặp đối xứng. (4) T12, §9, §12.2, §3.1 nói hiện trạng: NetworkPolicy cho `/internal` cần cổng riêng, `TokenReview` chưa làm - một giới hạn §16. (5) Hàng §16 của I29 giữ hệ quả còn thật, bỏ phần nói quá | Policy chặn đúng thứ T15 lo (pod lạ đọc mật khẩu role qua plaintext) mà không chạm đường công khai; NetworkPolicy cho ba service thì phải mở cho Traefik và IP của node nên không chặn được thứ T12 lo, còn rủi ro làm gãy đường công khai là thật - tách cổng là việc của một plan riêng. Phép thử đi bằng IP vì `pg_isready` thoát 2 cho cả NXDOMAIN lẫn bị chặn: tên ngắn ở namespace khác sẽ cho một phép thử âm xanh giả |
| D-P58 | §3.1, §3.2, §9 (Internal của S1, S2, ghi chú `/internal/*`), §12.1 (T12), §12.2, §13.5, §15.1, §16, D-P39 | `/internal/*` ở cổng nội bộ, NetworkPolicy chỉ cho pod của S2/S3 tới (S1) và của S1/S3 tới (S2), cộng SA token + `TokenReview`; Plan #65 ghi cả hai lớp chưa có | [v4.12, Plan #66] (1) `internalPortOnly(port)` (`@udp/http`) ở đầu app của S1 và S2: `/internal/*` tới qua cổng khác cổng nội bộ ⇒ `notFoundHandler`, 404 giống route không tồn tại; một app, hai listener; không cấu hình cổng nội bộ (dev, test, supertest) thì không chốt. (2) `CORE_BACKEND_INTERNAL_PORT`, `FLAG_SERVICE_INTERNAL_PORT`: bắt buộc ở production, không được trùng cổng công khai ở mọi môi trường. (3) Trong cụm: Service ClusterIP riêng `internal-core-backend`:3101, `internal-flag-service`:3102 - overlay kind đổi Service công khai thành NodePort, và tên `internal-…` tránh biến service link trùng khoá cấu hình; `CORE_BACKEND_URL`, `FLAG_SERVICE_URL` trỏ chúng. (4) NetworkPolicy: luật 1 cổng công khai cho mọi nguồn, luật 2 cổng nội bộ chỉ cho nhãn bên gọi - S1 ← `pd-controller`; S2 ← `core-backend`, `pd-controller`. (5) Cổng manifest: bên gọi dựng từ mã nguồn (service nào đọc `env.*_URL`), không Service NodePort nào mang cổng nội bộ. (6) E2E kind và k3s: Service 3 thật tới cả hai cổng nội bộ, route nội bộ có thật trả 401 ở cổng nội bộ và 404 ở cổng công khai; nhãn lạ và namespace khác bị chặn; đối chứng cổng công khai. (7) `closeServer` đặt `connection: close` từ lúc tắt - kết nối keep-alive bận từng giữ tắt êm tới thoát cưỡng bức. `TokenReview` tách sang Plan #67 | Policy theo pod nguồn chỉ tách được hai loại đường khi chúng ở hai cổng (D-P57). Chốt theo `req.socket.localPort` (cổng phía pod - không giả được bằng header, đúng qua keep-alive, IPv6, mọi biến thể đường dẫn đã đo) cho đúng bảo đảm "cổng công khai không phục vụ `/internal`" mà 32 tệp test dựng `createApp()` không phải đổi. Bên gọi của S1 thu về chỉ S3 vì S2 không gọi route nào của S1: mở cho S2 là mở cửa không ai dùng; hệ quả phụ: luật "S3 chỉ lấy `traffic`" (D-P39) có thêm lớp mạng. Dùng lại hai biến URL vì chúng vốn là "địa chỉ để service khác gọi". `TokenReview` cần RBAC, token chiếu và chế độ không cụm - độc lập với tách cổng |
| D-P59 | §3.1, §3.2, §9 (Internal của S1, S2, ghi chú `/internal/*`), §12.1 (T12), §12.2, §13.5, §15.1, §16, D-P39 | `/internal/*` có lớp mạng (D-P58) nhưng lớp ứng dụng chỉ là bí mật dùng chung; §16 ghi điều kiện gỡ: token chiếu + `TokenReview`, RBAC `system:auth-delegator`, chế độ không cụm cho dev và test | [v4.12, Plan #67] (1) Bên gọi gửi token chiếu của ServiceAccount riêng, audience theo đích (`INTERNAL_AUDIENCE`), đọc lại mỗi lời gọi, đọc thử lúc khởi động. (2) Bên nhận: `requireInternalIdentity` (`@udp/http`) mount ở cấp app ngay sau `internalPortOnly`; `tokenReviewVerifier` (`@udp/cluster-access/in-cluster`) đòi `authenticated`, `status.audiences` chứa audience của nó, username thuộc `INTERNAL_CALLERS`; nhớ dương 10 giây, dùng bản nhớ tới 60 giây CHỈ khi API server vắng, 401/403 của API server là cấu hình sai. (3) `INTERNAL_AUTH_MODE`: `secret` (dev, test) hoặc `token-review`, bắt buộc ở production; bên nhận ngoài cụm thì không khởi động. (4) RBAC: ClusterRole `udp-internal-token-review` chỉ `tokenreviews: create` cho `core-backend`, `flag-service` - LỆCH khỏi `system:auth-delegator` của §16 cũ, hẹp hơn (không `subjectaccessreviews`). (5) ValidatingAdmissionPolicy `udp-internal-identity`: workload và pod mang ba SA, hay nhãn ba tên, chỉ do người có `escalate` trên `clusterroles` hoặc đúng controller tạo, đổi template hay image; nhãn đi cùng SA cùng tên; khoá `exec`, `attach`, ephemeral container, TokenRequest, Secret token dài hạn, ConfigMap `udp-config-*`, Secret `udp-secrets`, năm Service và EndpointSlice của chúng. (6) Pod Security `baseline` cho namespace `udp`. (7) E2E kind và k3s, năm nhóm (§13.5) | Quyền tạo pod trong một namespace là quyền dùng mọi ServiceAccount ở đó: `TokenReview` một mình chỉ xác nhận cái tên mà kẻ tạo pod tự chọn - policy là thứ cho cái tên đó nghĩa. `TokenReview` chứ không JWKS (lối của Trusted Deploy, §8.3): ở cụm của chính UDP quyền thêm chỉ là một ClusterRoleBinding, và API server biết token còn gắn với pod đang sống. Audience theo đích: token gửi tới Service 2 không dùng lại được ở Service 1 nếu Service 2 bị chiếm. Ba vòng QA đổi thiết kế ở các chỗ ghi trong `docs/plans/plan67-plan.md` |
| D-P60 | §4.6, §12.2, §13.5 | §12.2 ghi `services/proxy` "chỉ trên service của nguồn metrics"; §4.6 nói RBAC "chỉ mở trên đúng service của nguồn metrics" | [v4.12, Plan #68] Bootstrap cấp `services/proxy` cho mọi Service trong `udp-system`; hai chỗ trong thiết kế sửa cho đúng mã | Thắt bằng `resourceNames` không làm được vì lúc bootstrap chưa biết tên Service mà adapter sẽ tạo; bảo đảm còn lại là `proxyService` chỉ gọi được service trong `udp-system`, chiều âm đã đo bằng `test:real` (403 tới Service ngoài `udp-system`) |
| D-P36 | §11.1, §11.2, §8.3 áp image, §5.2 `PipelineTemplateParams`, §9 Project | Template §11.1 là khối mã trong tài liệu, không nói giao cho developer thế nào; "CI ghi image tag lúc render" trong khi luồng áp image §8.3 chỉ đổi `image`; §11.2 "quét repo" không nói quét bằng gì, lưu ở đâu; pipeline Golden Path không nói test theo runtime | [v4.11, Plan #48] Template là dự án chạy được trong monorepo (`packages/golden-path`), sinh qua `GET /golden-path`; patch áp image gắn nhãn pod `app.kubernetes.io/version`, manifest đọc nhãn vào `service.version`; quét qua API công khai GitHub/GitLab ở S1, kết quả ở `projects.repo_scan`; `PipelineTemplateParams.languageRuntime` ⇒ lệnh và image test theo runtime | Mã developer chép nguyên văn phải là mã đã chạy — v3 từng phát tán một cơ chế không chạy. Không có nhãn thì `service.version` đứng yên ở giá trị lúc apply đầu, canary SERVICE_LEVEL so hai phiên bản mang cùng nhãn. Quét cục bộ đòi developer cài công cụ; API công khai không tốn gì và không nhận host lạ. `npm test` trên project Python là pipeline luôn đỏ |
| D-P35 | §6.5 toán tử `regex`, §6.6 đoạn mã Python, §6.8 "Bản Python" | Regex "cờ `u`, không backreference/lookaround" — mọi pattern V8 nhận là hợp lệ; bản Python "dùng lại vector test hash/delta" và nhận `picks=_picks` ở cả provider lẫn middleware | [v4.11, Plan #47] Ngữ pháp regex KHẢ CHUYỂN: `regexSyntaxIssue` từ chối thêm `\p{…}`, cờ nội tuyến và tên nhóm không phải định danh ASCII hoặc trùng — ở đường ghi của S1/S2 lẫn schema đọc của mọi SDK; vector dùng chung mở rộng sang regex (639 pattern) và giá trị mặc định của provider; phép so chéo ngôn ngữ với Service 2 thật; store theo request là MỘT `ContextVar` của module, không có tham số `picks` | Tập ký tự của `\p{…}` đổi theo phiên bản Unicode của runtime (ICU của V8 và bảng của Python không cùng nhịp): hai SDK không thể cho cùng kết quả, I26 vỡ bằng dữ liệu hợp lệ. Cờ nội tuyến và luật trùng tên đổi theo phiên bản V8 — cho phép chúng là để kết quả phụ thuộc bản Node của server. Vector hash/delta không phủ toán tử khó nhất; `picks` là cấu hình developer phải khai hai lần và có thể khai lệch |
| D-P34 | §7.2 ATTRIBUTE_SPLIT (FLAG_LEVEL), §9 Internal S2, §10.9 | "Rule ATTRIBUTE_BASED/SEGMENT serve variant mới; promote = đổi default variant" — không nói rule có hình gì, ai đổi default, bằng quyền nào | [v4.11, Plan #46] Rule là phân phối HAI variant như canary (`canaryPairOf`), bậc duy nhất đưa nhóm khớp sang 100%; chiến lược mang `autoDecide`, `finish`, `ruleIssue` — reconciler không rẽ theo tên; không tự quyết thì mỗi nhịp vẫn đo và ghi HOLD kèm số; PROMOTE tay: S3 gọi `PATCH /internal/flag-envs/:id {defaultVariantId}` mang người bấm (audit I40) rồi đóng DONE; `canaryPairOf(…, allowFull)` nhận 100% khi "lên 100%" chưa phải xong | `PATCH /internal/rules/:id` chỉ đổi TRỌNG SỐ, không đổi tập variant — rule một variant thì rollout không có gì để đổi mà không nới quyền ghi của S3. Đổi default cần người làm thật: một thay đổi cấu hình production không được ẩn danh. Rẽ theo tên chiến lược là một `if` nữa mỗi lần thêm chiến lược |
| D-P33 | §9 Domain/Day-2/Deployments, §10.6, §10.13 | `POST …/retry` không nói áp lại bằng cấu hình nào; `GET …/versions` "các bản nâng được"; Upgrade dialog "chọn phiên bản đích, changelog"; ClusterInfoCard "từ Project.metadata" | [v4.11, Plan #45] `retry` = job `DOMAIN_APPLY` loại `reapply` trên cấu hình ĐANG lưu (deploy → healthcheck → binding → báo consumer), từ chối khi bản adapter lệch registry; `versions` có tối đa MỘT bản (registry nạp một bản mỗi tool) kèm thay đổi capability và kết quả validator, không có changelog; `upgrade` nhận `toVersion`; `cluster` nằm ở phong bì CHI TIẾT project (từ `cluster_access` + credential), không ở hàng danh sách | Áp lại bằng bản mới hơn là nâng cấp lách validator (§8.6). Registry giữ một bản nên "danh sách bản" là lời hứa không có dữ liệu; adapter không mang changelog — thứ kiểm được là capability đổi gì và validator nói gì. Danh sách 50 project không cần 50 endpoint; `cluster_access` không có `region` nên ghép với credential |
| D-P31 | §4 Environment, §9 Environment/Provisioning/Internal S2, §2.2 `job_type`, §5.2 lớp nền Helm | Tạo environment gọi backfill của S2 — không nói gì về cluster của project đang chạy; `DELETE` "chặn nếu còn flag đang bật" trong khi `audit_logs`/`deployment_events` giữ environment bằng `Restrict`; `POST /jobs/:jobId/retry` cho mọi job | Job `ENVIRONMENT_APPLY` (JobType thứ tư) cho project có cluster: ADD bootstrap MỌI env rồi dựng phần theo env, REMOVE gỡ rồi xoá namespace; hàng environment bị xoá CÙNG transaction tạo job REMOVE (payload mang bản chụp). Xoá cứng với bốn điều kiện 409 (cuối cùng, rollout sống, flag bật, có lịch sử); audit của vòng đời environment KHÔNG mang `environment_id`. Tên ≤ 12 ký tự, bất biến; trần 8. S2 backfill qua ADR-05 (`environment.backfilled`, replica áp bằng snapshot). Lớp nền Helm ghi kho instance (`<release>-instances`) và gỡ instance mồ côi khi deploy. Retry CHỈ cho `ENVIRONMENT_APPLY`; hủy CHỈ cho PROVISION | Environment là ranh giới cô lập có namespace thật: thêm một hàng mà không dựng namespace là environment không deploy được. Xoá hàng trong transaction tạo job đóng khe để lịch sử mới xuất hiện giữa lúc kiểm và lúc xoá. Lịch sử append-only không bị xoá theo (SetNull là UPDATE trên bảng append-only). Tên bị cắt khi thành hậu tố thì hai env có thể ra cùng namespace. Interface adapter đang khoá — kho instance cho adapter biết env nào vừa đi mà không thêm hook. Job không đọc `CANCEL_REQUESTED` mà hiện "hủy được" là nói dối |
| D-P30 | ADR-06, §7.4, §9 Internal, §16 | Service 3 tự truy vấn Prometheus trong cluster qua `proxyService` (với token xin từ `/internal/clusters/:id/token`); nguồn SaaS của S3 không nói lấy khoá ở đâu | S1 THỰC THI phép đo thay S3: `POST /internal/environments/:envId/metrics` (một phép đo), `GET …/metrics-source` (siêu dữ liệu); S3 dùng `RemoteMetricsProvider` cùng chữ ký, lời gọi hỏng là `hasData: false` (I7); S1 đi `proxyService` cho nguồn trong cluster với truy cập cluster nhớ theo hạn token quản trị; `/internal/clusters/:id/token` giữ cho đường traffic của S3 | Khoá SaaS niêm phong bằng KEK chỉ S1 có — đưa cho S3 là thêm một nơi giữ bí mật, hay chia KEK. Cùng một đường tới cluster (`proxyService`), bớt một nơi giữ token. Đổi lại S3 phụ thuộc thêm S1: S1 chết ⇒ không dữ liệu ⇒ HOLD, đúng luật khi nguồn metrics chết |
| D-P29 | §5.2 `DomainAdapterContext`, `scope`; §5.3 `CapabilityId`; §5.5 Database / Cost; §13.2 d6 | "Operator cluster-scoped, chỉ CR theo namespace env" mà bối cảnh của adapter cluster-scoped không biết environment nào tồn tại; không capability cho kho đối tượng; d6 so ĐA-tập id binding với `provides` | `DomainAdapterContext.environments` (mọi environment, bộ hợp đồng chạy với hai); lớp nền Helm `perEnvironment` (release mỗi env ở `udp-system`, `targetNamespace` là namespace env) và `demand` (quota theo nhu cầu thật); `object.store` (18 capability); d6 so TẬP id và chỉ cho lặp khi mỗi bản mang `environmentId` riêng của project; route `GET /cost` qua `proxyService` | Không có danh sách env thì database hoặc bị cài operator ba lần (namespace-scoped) hoặc dùng chung giữa `dev` và `prod`. `udp-tooling` không ghi gì ở namespace env ngoài `udp-registry-pull` (§12.2), nên bản ghi ở `udp-system` và bộ cài đặt vào env. MinIO gọi là database thì consumer đòi PostgreSQL có thể nhận một bucket. Binding theo env là hình §2.2 đã có (`environmentId`); d6 cũ chỉ không biết tới nó |
| D-P28 | §5.2 `PipelineTemplateParams`, §5.3 `CapabilityId`, §5.5 IaC / Security, §9 danh mục mã | IaC "sinh bước pipeline cho CI/CD adapter" mà `PipelineTemplateParams` không có chỗ cho bước; không capability nào cho IaC và quét bảo mật; operator của cloud không nói cloud khác thì sao; Config Connector coi như Helm chart | `PipelineStep` + `PipelineTemplateParams.steps`; adapter chạy trong CI xuất `pipelineSteps` (registry kiểm: `requires: pipeline.trigger`, không trường bí mật), bước cấm `'` `\` `%` xuống dòng và tên phải là nhãn kebab; `infra.provision`, `security.scan` (17 capability); export `cloud` + mã `CLOUD_MISMATCH` (25 mã) chặn lúc lưu và lúc provisioning; `HelmChartRef.installer = "manifest-bundle"`; release đi kèm `before`, release nền `shared` (cert-manager) | Không có chỗ cho bước thì lưu ý v4 là lời hứa không có địa chỉ. Bước đi vào sáu cú pháp (YAML, chuỗi ba nháy của Groovy, `sh -c`, chỗ trống của template) — cấm ký tự nguy hiểm thì không phải thoát ở đâu. Cấu hình có bí mật mà lọt vào template là bí mật nằm trong repo của khách. ACK trên GKE không bao giờ chạy — báo lúc lưu tốt hơn một lượt deploy FAILED. Giả Helm cho một bundle là bản ghi nói dối bộ cài |
| D-P27 | §5.2 `WebhookDeployEvent`, `SaaSAdapter`; §8.3; §9 Webhooks | `POST /webhooks/cicd/:provider` lấy project từ payload; kiểu thiếu `pipelineId`, `status`, `commitTimestamp`, `workloadName` mà sơ đồ §8.3 dùng; "apply workload manifest"; GitHub Actions, GitLab CI, CircleCI là `SaaSAdapter` | Project trong ĐƯỜNG DẪN, mọi từ chối trước chữ ký đúng là cùng một 401; thân là JSON của UDP do template dựng và ký, header chữ ký theo nhà cung cấp; kiểu thêm bốn trường; secret sinh/xoay bằng route riêng, hiện một lần; deploy = merge patch image của workload ĐÃ CÓ mang nguyên mảng `containers` + `resourceVersion`, theo dõi ở hàng đợi `udp-deploy`, hạn đọc từ chính workload; CI dịch vụ đi lớp nền mô tả (gộp `RegistryAdapter`) có `requires: registry.oci` | Đọc thân để biết project là parse dữ liệu chưa xác thực và biến webhook thành oracle dò project. Thiếu `pipelineId` thì không chống trùng; thiếu `commitTimestamp` thì không có lead time DORA. Merge patch thay cả mảng: gửi `[{name, image}]` là xoá port, env, probe của container. Deploy trên hàng đợi job hạ tầng ngập `/jobs` và chặn lưu cấu hình domain. CI dịch vụ không gọi API nào lúc cài — `apiHost`/header xác thực của `SaaSAdapter` vô nghĩa ở đó |
| D-P26 | §5.5 Container Registry / Artifact Registry, §5.3, §12.2 | Kéo image riêng tư không nói bằng gì; §12.2 cấm `secrets` ngoài namespace của SA; `CapabilityId` không có kho package | Registry cloud kéo bằng định danh node; registry cần khoá khai `pullCredential`, nền tảng gộp vào `udp-registry-pull` mỗi env (bootstrap tạo rỗng, `udp-tooling` chỉ `get/update/patch` đúng tên đó); lớp nền `RegistryAdapter`; capability `packages.store` | Pull secret tĩnh cho ECR hết hạn sau 12 giờ. Adapter Helm là cluster-scoped, bộ hợp đồng cấm chạm namespace env — phân phối là việc của nền tảng. Ngoại lệ RBAC hẹp nhất có thể (một tên, không tạo/liệt kê/xoá), bộ kiểm vẫn đỏ với mọi dạng rộng hơn |
| D-P25 | §5.5 GitOps / Policy / Secrets, §12.2 | Policy "enforce khi provision" không nói gì về chính namespace của nền tảng; `secrets.store` không nói cơ chế; Flux vừa là GitOps tool vừa là cơ chế cài của UDP | Webhook policy miễn trừ `udp-system` + `kube-system`; binding `secrets.store` mang `provider` + định danh công khai; kho cloud qua CSI + workload identity; Vault không giữ unseal key; Flux = `flux2` + `flux2-sync`, cơ chế cài của UDP là `helm upgrade --install` độc lập (HelmRelease trong mô phỏng chỉ là bản ghi); repo Git chỉ `https://` | Policy chặn chính nền tảng là lỗi chỉ lộ ở lượt nâng cấp kế. Consumer phải biết lấy bí mật bằng cơ chế nào. Giữ unseal key là giữ chìa khoá mọi bí mật của khách. `ssh://` là một cấu hình khác hẳn; `http://` gửi token qua kênh trần |
| D-P24 | §5.3, §5.5 Service Mesh / Ingress / Progressive Delivery | Có cả mesh lẫn ingress ⇒ `AMBIGUOUS_PROVIDER` rồi người dùng chọn; controller tự biết router | Mesh thắng ingress (luật tất định); binding traffic mang `attributes.provider`; tổ hợp tool thật không chạy được khai bằng `conflicts` tool-level (Flagger ✗ Consul Connect, Spinnaker ✗ Dynatrace — Kayenta không có metric store); Argo Rollouts đi Consul/Kuma qua plugin Gateway API; chứng chỉ mTLS của Linkerd là cấu hình người dùng (issuer key là bí mật) | `anyOf` và oracle E8 đã định nghĩa "một nhánh là đủ", preference không biểu diễn được lựa chọn giữa hai capability. Không đoán router từ tên tool. Báo `CONFLICT` lúc lưu cấu hình tốt hơn deploy FAILED sau hai mươi phút. Sinh chứng chỉ trong adapter là drift giả vĩnh viễn và mTLS vỡ giữa hai lượt áp |
| D-P23 | §5.2 `HelmBasedAdapter`, §5.3, §5.5 Logging, §13.2 d14 | Một adapter Helm = một chart; `logs.sink` không nói giao thức; "Fluentd / Fluentbit" một dòng; d14 truyền một binding trống thuộc tính | Lớp nền nhận `companions` (release đi kèm theo thứ tự: áp xuôi, gỡ ngược, drift trên MỌI release, bí mật chỉ ở release chính) và `secretKeys` (khoá phẳng trong `Secret` cho `secretKeyRef`); `logs.sink@1` mang `protocol` + TÊN `Secret`; hai forwarder `requires: logs.sink`; d14 dựng binding mới CÙNG HÌNH với binding đang dùng, chỉ đổi provider và endpoint | Phần lớn backend là 2–3 chart (máy chủ, giao diện, bộ thu); Linkerd, Istio ở Plan #33 cũng vậy. Forwarder đoán giao thức là gửi log vào endpoint không hiểu chúng. Binding thiếu thuộc tính của một capability có hợp đồng dây là binding SAI — adapter từ chối nó là đúng, nên phép kiểm phải đưa binding hợp lệ; nó vẫn đòi SUCCESS và có ghi |
| D-P22 | §2.2 `tool_config`, §5.2, §5.4, §7.4, §12.2 | Trường secret "mã hoá trước khi lưu" không nói gì về dây; `SaaSAdapter` ghi TÊN secret trỏ vào kho không tồn tại; §12.2 "không `secrets` ngoài namespace" nhưng bootstrap cấm tuyệt đối; MetricsProvider "đăng ký kèm" không nói bằng cách nào; truy vấn lỗi PromQL không nói gì về nhánh chưa từng lỗi | Bí mật niêm phong envelope, AAD `domain:<TYPE>:<field> \| project \| dek`; dây chỉ thấy `{ "$udpSecret": "kept" }`, gửi lại = giữ bản cũ khi CÙNG tool; payload job niêm phong, mở chỉ trong bộ nhớ worker. Trên cluster khoá vào `Secret` của `udp-system` (Role `udp-tooling` có `secrets` CHỈ ở đó, bộ kiểm RBAC đỏ ở ClusterRole/namespace khác), ConfigMap mang băm; drift đọc lại Secret nhưng chỉ nêu TÊN khoá. Adapter `provides: metrics.query` xuất `metricsSource` cạnh export mặc định, registry kiểm version lúc nạp; S1 chọn nguồn theo binding của environment. Lỗi PromQL = `(lỗi or 0 * tổng)` | Bí mật trên dây hay trong payload job là rò qua mọi bản sao lưu và mọi log request. Thêm thuộc tính vào `DomainAdapter` là nới interface 7 + 6 đã đóng băng — export có tên giữ C2 = 0 tệp ngoài thư mục adapter. Vector rỗng khi 0 lỗi làm canary tốt nhất HOLD mãi (tìm ra khi viết provider SaaS) |
| D-P21 | §8.2, §8.6, §9 Domain, §5.3 | `PUT /domains` trả 202 {jobId} riêng; `rebindProvider` đổi mọi binding cùng capability của project; quét drift và nâng cấp chạy trong job | `PUT /domains` MỘT hình response cho mọi trạng thái (thêm `job`, `null` khi nháp); job `DOMAIN_APPLY` mang trạng thái ĐÍCH trong payload, bảng chỉ đổi theo thay đổi đã áp; `rebindProvider` lọc theo `domain_config_id` của domain đang đổi; quét drift NGAY là đồng bộ (chỉ đọc) qua cổng `scanDrift`, nâng cấp là job; tắt domain chạy SAU mọi deploy và rebind; hook một-lần (`detectDrift`, `onDependencyChanged`, `upgrade`, `healthcheck`) của adapter theo namespace chạy trên mọi environment | Hai hình response cho một route là hai hợp đồng mà golden không kiểm được. Ghi đích vào bảng trước khi áp là để Portal và drift nói về thứ chưa tồn tại. §5.3 cho phép nhiều provider không-exclusive cùng capability: rebind theo capability ghi đè binding của provider kia và preference không còn gì để chọn (test tìm ra). Quét chỉ đọc không cần hàng đợi |

**Cưỡng chế bằng máy, không bằng trí nhớ:** I38 (`tests/i38-query-keys.test.ts`: mọi key phạm vi env mang `envId`, không `queryKey: [` trần ngoài `query-keys.ts`), golden capture (`services/core-backend/tests/wire-golden.test.ts`: mỗi route Portal gọi có một response thật đã ghi và schema parse được nó; controller Portal tiêu thụ không gọi `res.json` trần), và lint thiết kế của Portal (không em-dash trong chữ giao diện, chỉ Lucide, màu chỉ qua token).

---

## 11. Golden Path Template

### 11.1 Create New Service — Cấu trúc template Node.js

```
my-service/
├── src/
│   ├── index.ts               ← Entry point: OpenFeature + Prometheus setup
│   ├── app.ts                 ← Express app setup
│   └── routes/
├── Dockerfile                 ← Multi-stage build
├── .github/
│   └── workflows/
│       └── udp.yml            ← CI/CD pipeline template
├── k8s/
│   ├── deployment.yaml        ← K8s Deployment manifest
│   └── service.yaml           ← K8s Service manifest
├── package.json
└── tsconfig.json
```

> **[v4.11, Plan #48, D-P36] Hiện thực: `packages/golden-path`.** Template là dự án THẬT chứ không phải chuỗi văn bản: `templates/node` (cây trên, thêm `src/telemetry.ts` và `tests/app.test.ts`) được typecheck, lint và khởi động trong test của `@udp/golden-path` — kể cả với `UDPFeatureFlagProvider` thật trên transport giả, chứng minh nhãn `ff` tự có; `templates/python` (FastAPI: `app/main.py`, `app/telemetry.py`, `tests/`, `requirements*.txt`, `pytest.ini`) qua ruff, mypy `--strict` và pytest ở job CI `python`; `templates/common/k8s` dùng chung. `GET /projects/:id/golden-path` sinh cây theo runtime: thay `golden-path-app` bằng slug của project (tên workload mà luồng áp image tìm), `REGISTRY_REF` bằng registry của binding `registry.oci`, phiên bản `workspace:*` của provider bằng bản phát hành, và **tên gói** bằng tên phát hành `udp-openfeature` (`PROVIDER_PUBLIC_NAME`, §6.8) — **bốn** phép thay, không ba. Template **giữ** tên trong kho để còn chạy được trong monorepo (`template-provider.test.ts` chạy nó với provider thật qua workspace); chỉ **cây sinh cho khách** mang tên công khai, và phép thay **NÉM** khi template dùng một subpath không được phát hành (`./testing`). **[v4.12, Plan #62]** Template Node nhận số version lúc render (`PROVIDER_RELEASE`), còn template Python ghim một **khoảng** trong `requirements.txt` — hai đầu khác nhau, nên một ô của `package-boundaries.test.ts` đòi cả hai **đúng bằng** chuỗi tính ra từ version đang phát hành (`^<maj>.<min>.0` và `>=<maj>.<min>,<<maj+1>`), chứ không chỉ "khoảng có chứa version" — phép có chứa cho phép một khoảng rộng tuỳ ý (`>=0.1,<1` chứa cả `0.2.0` còn `^0.1.0` thì không); thêm pipeline của tool CI/CD đang bật ở đúng đường của tool (`.github/workflows/udp.yml`, `.gitlab-ci.yml`…). Manifest đặt `OTEL_SERVICE_NAME` và `service.version=$(SERVICE_VERSION)` với `SERVICE_VERSION` đọc nhãn pod `app.kubernetes.io/version` mà luồng áp image §8.3 gắn theo image. Pipeline chạy test THEO RUNTIME (`PipelineTemplateParams.languageRuntime`): `npm ci && npm test` trong `node:22-alpine`, `pip install -r requirements-dev.txt && pytest -q` trong `python:3.12-slim`; runtime khác ⇒ bước test dừng pipeline kèm lời nhắn — sáu template trước đó ghim `npm test`. Portal: trang **Mã nguồn** — cây tệp, xem, sao chép, tải `.zip` (bộ ghi zip tối giản, không phụ thuộc).

**Bắt buộc include trong template [v4 viết lại toàn bộ]:**

> **Vì sao mục này phải viết lại:** template của v3 dùng `UDPTelemetryHook` ghi vào **OpenTelemetry baggage** rồi để middleware đọc ra. Cách đó **không chạy**: context và baggage của OTel là bất biến, `propagation.setBaggage()` trả về một context *mới* mà middleware đang chạy không nhìn thấy. §6.6 đã phân tích đầy đủ. Vì §11 là code mà developer copy thẳng vào ứng dụng của họ, để nguyên nghĩa là phát tán một cơ chế không hoạt động, và **C1 sẽ không có dữ liệu** ở mọi project dựng từ Golden Path.

```typescript
// ─────────────────────────────────────────────────────────────
// src/telemetry.ts — thiết lập MỘT LẦN, trước khi tạo Express app
// ─────────────────────────────────────────────────────────────
import { OpenFeature } from "@openfeature/server-sdk";
// Hook CHÍNH THỨC của OpenFeature: span attribute + counter theo OTel semconv.
// Không tự viết lại — `feature_flag.variant` của v3 đã deprecated, nay là
// feature_flag.result.variant / feature_flag.result.reason / feature_flag.provider.name
import { SpanHook, MetricsHook } from "@openfeature/open-telemetry-hooks";   // [v4.7] 1.0: SpanHook thay TracingHook
import { UDPFeatureFlagProvider } from "udp-openfeature";

const provider = new UDPFeatureFlagProvider({
  host: process.env.UDP_FLAG_HOST!,
  // SDK key mang sẵn (project, environment). Không truyền projectId:
  // projectId không phải bí mật (ADR-03)
  sdkKey: process.env.UDP_SDK_KEY!,
});
try {
  await OpenFeature.setProviderAndWait(provider);
} catch (err) {
  // [v4.7] Quá initTimeoutMs (10s) hoặc khoá bị từ chối: app VẪN khởi động và trả default
  // trong code; provider tiếp tục thử nền và phát READY khi có snapshot. Một sự cố của UDP
  // không được chặn khởi động của khách
  console.warn("UDP flags chưa sẵn sàng — chạy với default", err);
}

// Hai hook chính thức lo span và counter chuẩn semconv
OpenFeature.addHooks(new SpanHook(), new MetricsHook());

// [v4.7] KHÔNG còn bước cài UDPRequestLabelHook: provider TỰ gắn (provider.hooks) và tự
// nhận danh sách trackedFlags qua SSE — developer không cấu hình gì (tính chất b, §6.8)
```

```typescript
// ─────────────────────────────────────────────────────────────
// src/app.ts — middleware phải bọc TOÀN BỘ handler
// ─────────────────────────────────────────────────────────────
import express from "express";
import { collectDefaultMetrics, register } from "prom-client";
import { udpMetricsMiddleware } from "udp-openfeature/metrics"; // [v4.7] subpath, prom-client là peer

collectDefaultMetrics();
const app = express();

// BẮT BUỘC và phải đăng ký TRƯỚC mọi route.
// Bên trong nó dùng AsyncLocalStorage (KHÔNG phải OTel baggage) để mở một
// store theo từng request; UDPRequestLabelHook (provider tự gắn) ghi variant vào store đó;
// khi response kết thúc, middleware phát metric:
//
//   http_server_request_duration_seconds{
//     service_name, service_version, http_route,
//     http_request_method, http_response_status_code,
//     ff        // "" cho series tổng, hoặc "<flagKey>=<variant>"
//   }
//
// Một series không nhãn + một series cho MỖI tracked flag đã đánh giá.
// Cộng thêm, không nhân chéo (§6.6, chi phí đo ở E14).
// [v4.7] service_name lấy từ OTEL_SERVICE_NAME và PHẢI bằng workloadName của rollout;
// service_version từ service.version trong OTEL_RESOURCE_ATTRIBUTES (thiếu ⇒ "unknown").
// Route không khớp ghi "UNMATCHED" — không bao giờ URL thô.
app.use(udpMetricsMiddleware());

app.get("/metrics", async (_req, res) => {
  res.set("Content-Type", register.contentType);
  res.end(await register.metrics());
});
```

**[v4.8] Hiện thực tham chiếu: `apps/sample-app`.** Biến môi trường: `UDP_FLAG_HOST`, `UDP_SDK_KEY`, `PORT` (3010), `OTEL_SERVICE_NAME` (= `workloadName` của rollout, mặc định `sample-app`), `OTEL_RESOURCE_ATTRIBUTES` (`service.version=<imageTag>`), `CHAOS_ENABLED` (mặc định `false` — ứng dụng thật không bao giờ phơi công cụ bơm lỗi), `CHECKOUT_FLAG_KEY`, `PROBE_USERS`. `setProviderAndWait` trong try/catch; `/healthz`, `/metrics`, `/chaos/*` đăng ký TRƯỚC middleware (không phải lưu lượng người dùng, không làm bẩn tỉ lệ lỗi hay số route); tắt êm SIGTERM/SIGINT. Sample-app chỉ dùng entry công khai của provider (design-lint cưỡng chế) — không `@udp/config`, không subpath `./testing`.

**Bản Python — cùng ngữ nghĩa, khác cơ chế mang ngữ cảnh:**

```python
# telemetry.py — AsyncLocalStorage của Node tương ứng contextvars của Python
from openfeature import api
from openfeature.contrib.hook.opentelemetry import TracingHook  # [v4.7] contrib Python chỉ có TracingHook, chưa có MetricsHook
from udp_openfeature import UDPFeatureFlagProvider
from udp_openfeature.metrics import UDPMetricsMiddleware  # [v4.11] extra `metrics` (prometheus-client)

provider = UDPFeatureFlagProvider(UDP_FLAG_HOST, UDP_SDK_KEY)
api.set_provider(provider)
api.add_hooks([TracingHook()])  # UDPRequestLabelHook do provider tự gắn, như bản Node

# app.py — middleware mở store theo request và phát metric khi response xong
app.add_middleware(UDPMetricsMiddleware)                 # ASGI: FastAPI, Starlette
# app.wsgi_app = UDPMetricsWSGIMiddleware(app.wsgi_app)  # WSGI: Flask
```

> `contextvars` được chọn vì nó là cơ chế duy nhất của Python truyền được ngữ cảnh qua `await` mà không phải chuyền tay tham số; mỗi luồng WSGI có ngữ cảnh riêng nên MỘT cơ chế phủ cả ASGI lẫn WSGI. **[v4.11, Plan #47]** Bản trước đưa `picks=_picks` cho cả provider lẫn middleware — một tham số developer phải khai hai lần và có thể khai lệch (hook ghi store A, middleware đọc store B: nhãn `ff` biến mất im lặng). Bản hiện thực dùng MỘT `ContextVar` của module, như `requestStore` toàn tiến trình của bản Node.

**Ba điều kiện để C1 hoạt động, và điều gì xảy ra khi thiếu:**

| Điều kiện | Thiếu thì sao |
| --------- | -------------- |
| `udpMetricsMiddleware()` đăng ký trước mọi route | Không có store ⇒ hook không có chỗ ghi ⇒ metric không có nhãn `ff` ⇒ **[v4.4]** thiếu middleware thì `probe()` pha 1 trả `hasSeries = false` và Portal **chặn** tạo rollout FLAG_LEVEL với lý do rõ ràng (§8.5); thiếu hook (có middleware) thì probe pha 2 ở S3 không thấy nhãn `ff` — rollout HOLD không áp bậc nào, quá `labelWaitSeconds` thì FAILED/EXPIRED kèm lý do. Không bao giờ chạy mù |
| **[v4.7]** Provider là `UDPFeatureFlagProvider` (hook tự gắn — không còn bước cài hook) | Provider khác không gắn hook ⇒ metric có series tổng nhưng không tách được nhánh flag; cùng hệ quả như trên |
| `service_version` khớp **đúng** image tag đang chạy | Canary `SERVICE_LEVEL` không phân biệt được version cũ và mới. **[v4.7]** Middleware đọc `OTEL_SERVICE_NAME` (PHẢI bằng `workloadName` của rollout) và `service.version` trong `OTEL_RESOURCE_ATTRIBUTES` (vd `OTEL_RESOURCE_ATTRIBUTES=service.version=<imageTag>`); thiếu ⇒ `"unknown"`. Manifest của template đặt cả hai (CI ghi image tag lúc render). `probe()` bắt lỗi này ngay lúc tạo rollout |

> **Giới hạn trung thực, phải nói khi bảo vệ:** flag được đánh giá **sau** khi response đã gửi, hoặc trong job nền, sẽ không có store nên không được gắn nhãn — chỉ có counter của `MetricsHook` (bản Node; contrib Python chưa có MetricsHook — chỉ span của `TracingHook`). Ngôn ngữ ngoài Node.js và Python cần port middleware và cơ chế store tương ứng. Cả hai ghi ở §16.

**Dockerfile (multi-stage build):**

```dockerfile
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:20-alpine AS production
WORKDIR /app
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
EXPOSE 3000
CMD ["node", "dist/index.js"]
```

**CI/CD pipeline template `.github/workflows/udp.yml`:**

```yaml
name: UDP CI/CD

on:
  push:
    branches: [main]

jobs:
  build-and-deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Run tests
        run: npm test

      - name: Build Docker image
        run: |
          docker build \
            -t ${{ vars.REGISTRY }}/${{ vars.IMAGE_NAME }}:${{ github.sha }} .

      - name: Push to registry
        run: |
          docker push ${{ vars.REGISTRY }}/${{ vars.IMAGE_NAME }}:${{ github.sha }}

      - name: Notify UDP webhook
        env:
          SECRET: ${{ secrets.UDP_WEBHOOK_SECRET }}
        run: |
          # Dựng body TRƯỚC, ký ĐÚNG chuỗi byte sẽ gửi đi.
          # v3 ký trên toJSON(github.event) nhưng gửi một JSON khác — verify
          # luôn thất bại vì HMAC được tính trên nội dung không phải body.
          BODY=$(jq -nc \
            --arg env    "${{ vars.UDP_ENVIRONMENT }}" \
            --arg status "success" \
            --arg sha    "${{ github.sha }}" \
            --arg ts     "${{ github.event.head_commit.timestamp }}" \
            --arg tag    "${{ github.sha }}" \
            --arg wl     "${{ vars.UDP_WORKLOAD_NAME }}" \
            --arg run    "${{ github.run_id }}" \
            '{environment:$env, status:$status, commitSha:$sha,
              commitTimestamp:$ts, imageTag:$tag, workloadName:$wl, pipelineId:$run}')

          SIG=$(printf '%s' "$BODY" \
            | openssl dgst -sha256 -hmac "$SECRET" -binary \
            | xxd -p -c 256)

          curl -sS -X POST "${{ vars.UDP_WEBHOOK_URL }}/github" \
            -H "X-Hub-Signature-256: sha256=$SIG" \
            -H "Content-Type: application/json" \
            -H "Idempotency-Key: ${{ github.run_id }}-${{ github.run_attempt }}" \
            --data-raw "$BODY"
```

**Bốn điểm của template webhook, mỗi điểm chặn một lỗi thật:**

| Điểm | Lỗi nó chặn |
| ---- | ----------- |
| Ký đúng chuỗi byte của body (`printf '%s'`, không phải `echo`) | `echo` thêm ký tự xuống dòng vào cuối, HMAC lệch, verify thất bại. Đây là lỗi kinh điển và rất khó chẩn đoán vì thông báo chỉ nói "chữ ký sai" |
| Không gửi `projectId` trong body | `projectId` không phải bí mật (ADR-03). Project suy ra từ webhook secret, giống cách SDK key suy ra environment. Gửi trong body vừa thừa vừa mời người ta thử đổi |
| Gửi `commitTimestamp` từ `head_commit.timestamp` | Không có nó thì **Lead Time for Changes** của DORA không tính được, và không suy ra được từ `commitSha` nếu không gọi ngược API của Git provider (§8.3) |
| `Idempotency-Key` gồm cả `run_attempt` | Bấm "Re-run job" trên GitHub phải được coi là **lần deploy mới**, không phải bản lặp của lần cũ. Dùng mỗi `run_id` thì lần chạy lại bị nuốt |

### 11.2 Import Existing Repo

```
Cơ chế:
1. Quét repo → nhận diện ngôn ngữ/framework qua package.json, requirements.txt, pom.xml
2. Có Dockerfile chưa → thiếu thì đề xuất Dockerfile phù hợp
3. Có endpoint /metrics chưa → thiếu thì đề xuất thêm Prometheus client
4. Có OpenFeature SDK chưa → thiếu thì đề xuất các bước tích hợp
5. [v4] Có udpMetricsMiddleware và UDPFeatureFlagProvider (hook tự gắn [v4.7]) chưa
       → thiếu thì đề xuất, VÀ đánh dấu project là "chưa sẵn sàng cho
         flag-level rollout" ngay trên dashboard, không đợi tới lúc
         người dùng tạo rollout mới báo 422
6. [v4] service_version có được inject vào manifest không
       → thiếu thì canary SERVICE_LEVEL không phân biệt được version
7. Sinh file CI/CD pipeline khớp với CI/CD tool đã nhận diện
8. Developer duyệt từng đề xuất một → bắt đầu dùng IDP

Nguyên tắc: CHỈ phát hiện và đề xuất — KHÔNG BAO GIỜ tự sửa code của developer.
            Developer giữ toàn quyền trên repository của mình.
```

> **[v4.11, Plan #48, D-P36] Hiện thực.** `POST /projects/:id/repo-scan` (DEVELOPER) đọc repo của project Import Existing qua API CÔNG KHAI của GitHub (cây một lời gọi + tệp thô) hoặc GitLab (cây theo trang + tệp thô) — chi phí 0, host gọi đi cố định nên không có đường SSRF; `token` tuỳ chọn cho repo riêng tư chỉ sống trong lượt quét. Trần `REPO_SCAN`: cây 20 000 mục, 60 tệp đọc, 256 KiB mỗi tệp, 15 giây mỗi lời gọi. Bộ quét là hàm THUẦN `scanRepository` của `@udp/golden-path`: tám bước thành phát hiện `ok | missing | unknown` (runtime và framework, Dockerfile, Prometheus client, OpenFeature SDK, provider UDP, middleware đo, `service.version` trong manifest, pipeline đã báo deploy về UDP), mỗi phát hiện thiếu kèm đề xuất và tệp mẫu Golden Path mang đúng slug và registry của project (pipeline: tệp mà adapter CI/CD đang bật sinh). `unknown` là trung thực: repo lớn hơn trần, manifest ở repo GitOps. Kết quả mới nhất lưu ở `projects.repo_scan`; thẻ **Sẵn sàng cho flag-level rollout** ở Tổng quan đọc nó (`flagLevelReady` = có provider VÀ middleware), trang Mã nguồn hiện từng phát hiện để developer duyệt — không nút nào ghi vào repo. Host khác GitHub/GitLab ⇒ 422 nói rõ (§16).

> **Vì sao bước 5 và 6 phải nằm ở đây chứ không chỉ ở màn tạo rollout:** `probe()` (§8.5) là lưới an toàn cuối cùng, nhưng nó chỉ chạy khi người dùng đã muốn tạo rollout. Phát hiện ngay lúc import cho họ biết cần làm gì **trước khi** cần tới nó, và biến "C1 không dùng được với repo có sẵn" thành một checklist hai dòng. Đây cũng là chênh lệch trải nghiệm giữa `Create New` và `Import Existing` mà §16 ghi nhận.

---

> **[v4.12, Plan #61, D-P54] Đóng gói image.** Mục **Đóng gói** của trang Mã nguồn (`GET/PUT /projects/:id/build`):
> chiến lược (tự động / ghim Dockerfile / ghim Buildpacks), thư mục build, Dockerfile, ngôn ngữ (suy từ quét repo hay
> runtime), bước test (mặc định theo ngôn ngữ / tự khai / tắt tường minh), danh tính build (dán dòng kết quả của script
> chủ tài khoản cloud chạy một lần — UDP không tạo trust bên thứ ba), lịch vá image nền theo CI. Quét repo nhận thêm Go,
> .NET, Ruby, PHP, Rust, trang tĩnh, Maven/Gradle; mục "Đóng gói image" nói rõ Buildpacks build được hay cần Dockerfile
> (Rust). Mọi image và action do UDP chọn ghim digest/SHA ở MỘT chỗ (`@udp/config` `BUILD_TOOLCHAIN`, `STEP_IMAGES`);
> `pnpm toolchain:check` (workflow thứ Hai) báo bản vá, tag bị đẩy lại, ghim hỏng. CI của UDP có job `build-smoke`
> build sáu ứng dụng mẫu bằng ĐÚNG đoạn shell renderer sinh rồi chạy image. **[61d-1]** Phần **Ký image**: script danh
> tính tạo luôn khoá ký trong KMS của cloud của project, dán dòng kết quả là có khoá; danh sách khoá (dấu vân tay, URI
> KMS, ngày thêm, gỡ — khoá đầu ký, mọi khoá được chấp nhận khi kiểm), chữ ký tương thích bật/tắt, chế độ bắt buộc (tắt
> có xác nhận), chi phí KMS ở cloud của khách nói rõ. Job CI `signing-e2e` ký bằng ĐÚNG đoạn shell renderer sinh trên
> zot (có API referrers) và distribution (không có), kiểm bằng cosign, skopeo và cổng deploy.

## 12. Bảo mật và Multi-tenancy

UDP giữ credential cloud của người khác và có quyền thay đổi hạ tầng production của họ. Mục này tập hợp các biện pháp đã rải rác ở trên thành một mô hình đe dọa mạch lạc.

### 12.1 Mô hình đe dọa

| # | Đe dọa | Kịch bản | Biện pháp |
| - | ------ | -------- | --------- |
| T1 | **Rò cấu hình flag và danh sách người dùng** | Kẻ tấn công biết `projectId` (không phải bí mật) và gọi endpoint SDK | Bắt buộc SDK key; project/env suy ra **từ key**, không từ tham số (ADR-03). `CLIENT` key dùng **remote evaluation qua OFREP**: không rule nào rời server, nên không có gì để rò. v3 định "lược PII rồi vẫn gửi rule" — cách đó vừa rò (salt public nên hash `targetingKey` bị dictionary attack, rule `SEGMENT` không được lược, delta qua SSE không được lược) vừa **sai kết quả** (bỏ một rule làm đổi rule nào khớp tiếp theo). Bất biến I11 . **[v4.6]** OFREP là một oracle thành viên có giới hạn: gửi `targetingKey` tuỳ ý rồi đọc `reason`/`variant` là suy ra được ai nằm trong danh sách USER_BASED/segment. Giảm nhẹ: trần theo IP và (khoá, IP), không trả `ruleId`; phần còn lại ghi §16 |
| T2 | **Đánh cắp credential cloud** | Truy cập được DB dump | Envelope encryption AES-256-GCM, DEK riêng từng project, KEK ở KMS ngoài DB (§4.3). DB dump một mình là vô dụng |
| T3 | **Rò credential qua log** | SDK cloud ném lỗi có kèm credential trong `error.config` | `ResolvedCredential` chặn serialize; hàm `redact()` dùng chung ở request logger, `AuditLog`, `ProvisioningJob.last_error` |
| T4 | **Leo thang quyền ngang** | User A đọc/sửa project của User B bằng cách đổi `projectId` trên URL | `requireProjectRole` kiểm tra `ProjectMember` ở **mọi** endpoint có `:projectId`; test tích hợp quét toàn bộ route để bảo đảm không route nào thiếu (§13) |
| T5 | **Leo thang quyền dọc** | DEVELOPER bật flag ở production | Ma trận quyền §2.2. **[v4.5]** Module `flag` của S1 kiểm `Environment.is_production` sau khi xác định (project, flag, env) — mức quyền chỉ biết sau khi đọc env nên không làm ở middleware; bật ở production còn cần xác nhận hai bước (428 `CONFIRMATION_REQUIRED`) |
| T6 | **Giả mạo webhook** | Gửi POST giả để kích hoạt deploy image độc hại | Verify chữ ký theo từng nhà cung cấp, so sánh hằng thời gian; secret mã hóa, xoay vòng được; ghi nhận lần verify thất bại để phát hiện dò quét. **[v4.12, Plan #61]** Secret lộ cũng không đủ: image phải thuộc repository của project và mang chữ ký của khoá KMS của project, đúng commit, đúng nhánh của environment, mới hơn bản đang chạy (cổng deploy §8.3). **[v4.12, Plan #61 61d-2a]** Lớp thứ ba, Trusted Deploy (AC-11): lỗi báo phải mang token OIDC của CHÍNH lượt chạy CI, và token đó dùng đúng MỘT lần (I41). Đây là lớp duy nhất chứng minh được **lượt chạy** là thật: hai lớp trên chỉ chứng minh thân không bị sửa và byte được deploy. Cần nó vì `UDP_WEBHOOK_SECRET` rất hay được đặt làm org-level secret, nên một repo khác trong cùng tổ chức đọc được nó — lúc đó claim của token là cổng cuối cùng |
| T7 | **Lạm dụng SDK endpoint** | Dùng key hợp lệ để bào tài nguyên | Rate limit theo key (mở stream có limiter và trần riêng); `last_used_at` phát hiện bất thường; **[v4.9]** thu hồi key: request mới bị từ chối ngay, stream đang mở không nhận thêm dữ liệu và đóng NGAY khi replica thấy `sdkkey.revoked`; vòng kiểm 5 giây chỉ còn là lưới dự phòng |
| T8 | **Tài nguyên mồ côi tiêu tiền** | Job chết giữa chừng | Sổ `ProvisionedResource` ghi **trước** lời gọi cloud + compensation theo thứ tự ngược + tag `udp.project` + `orphan-scan.job` + `GET /admin/orphan-resources` (§4.4, §8.1). Tài nguyên xóa không được đánh `ORPHAN_SUSPECTED` chứ không nuốt lỗi |
| T9 | **CSRF trên Portal** | Trang độc dụ trình duyệt gọi API bằng cookie sẵn có | Cookie `httpOnly` + `SameSite=Lax` + header `X-CSRF-Token` (double-submit) — giữ nguyên từ v2 |
| T10 | **Escape giữa các tenant trên cluster** | Workload của project A đọc secret của project B | Mỗi (project, environment) một namespace riêng + NetworkPolicy mặc định deny + ResourceQuota. **Giới hạn được ghi nhận:** đây là cô lập ở mức namespace, không phải mức kernel — xem §16 |
| **T11** | **SSRF qua cấu hình do người dùng nhập** [NEW v4] | `tool_config` của một SaaS adapter nhận endpoint tùy ý. Người dùng nhập `http://169.254.169.254/latest/meta-data/iam/security-credentials/` (metadata service của EC2) hoặc `http://10.0.0.5:9090`, rồi adapter chạy **bên trong hạ tầng của UDP** gọi hộ và trả kết quả về Portal. Kẻ tấn công đọc được credential của chính control plane hoặc quét mạng nội bộ | **Egress guard** bắt buộc: mọi HTTP ra ngoài của adapter đi qua `ctx.fetch` (§5.2), không dùng `fetch` toàn cục. Guard làm bốn việc: (1) chỉ cho scheme `https`, (2) **resolve DNS trước** rồi kiểm IP đích, chặn private/loopback/link-local/CGNAT và đặc biệt `169.254.0.0/16`, (3) **kiểm lại sau mỗi redirect** vì DNS rebinding có thể đổi kết quả giữa lần kiểm và lần kết nối, (4) chặn redirect tới scheme khác. Lint chặn `import fetch` trong thư mục adapter |
| **T12** | **Lạm dụng endpoint nội bộ** [NEW v4] | Một pod bất kỳ trong cluster gọi `POST /internal/clusters/:id/token` của Service 1 và nhận token vào cluster của tenant khác | NetworkPolicy chỉ cho pod của S2/S3 tới cổng nội bộ, **và** xác thực bằng ServiceAccount token + `TokenReview` ở tầng ứng dụng (không tin mỗi NetworkPolicy, phòng khi nó bị cấu hình sai). **[v4.12, Plan #66]** **Hiện trạng:** lớp mạng có - `/internal` chỉ ở cổng nội bộ, NetworkPolicy theo nhãn bên gọi (Service 1 ← Service 3; Service 2 ← Service 1, Service 3; v4 ghi "S2/S3" cho Service 1, nhưng Service 2 không gọi route nào của nó), đo bằng phép thử kẹp ở kind và k3s. **[v4.12, Plan #67]** Lớp ứng dụng có: bên gọi gửi token chiếu của ServiceAccount riêng (audience theo đích), Service 1 và Service 2 hỏi `TokenReview` và chỉ nhận đúng bên gọi; ValidatingAdmissionPolicy `udp-internal-identity` để ba ServiceAccount chỉ dùng được bởi ba Deployment do người cài dựng (D-P59). Bí mật dùng chung là lớp thứ ba. Đang có thêm: ingress không route `/internal`, route token chỉ cấp `traffic`, kiểm lease ở `PATCH /internal/rules/:id`. Giới hạn ở §16. Với `PATCH /internal/rules/:id`, S2 còn kiểm `ruleId` có thuộc `RolloutSession` mà bên gọi **đang giữ lease** hay không — chỉ có token hợp lệ là chưa đủ |
| **T13** | **Token vào cluster tenant bị rò hoặc sống quá lâu** [NEW v4] | Kubeconfig dài hạn nằm trong DB hoặc trên đĩa; DB dump là mất cluster | ADR-06: **không lưu kubeconfig**. Mỗi lần cần, S1 dùng credential cloud lấy token cloud ngắn hạn rồi gọi `TokenRequest` lấy **bound SA token sống 1 giờ**, giữ trong bộ nhớ, xin lại trước hạn. Bất biến **I24** kiểm không có token nào sống quá 1 giờ được ghi xuống database hay đĩa |
| **T14** | **Chiếm chủ thể tin cậy của CI bằng cách lấy lại một cái TÊN đã trống** [NEW v4.12, Plan #61 61d-2b-0] | Danh tính build tin chủ thể JWT theo TÊN (`repo:acme/web:ref:refs/heads/main`). Project đổi tên repo, hay chủ sở hữu `acme` bị xoá rồi bị đăng ký lại; ai tạo được repo tên `acme/web` sẽ có token khớp chủ thể được tin ⇒ đẩy image vào đúng repository của project (qua được cổng `assertOwnImage`) và **ký bằng khoá KMS của project** (qua được cả cổng chữ ký 61d-1). Một hình có ký tự đại diện (`repo:acme@<sao>/web@<sao>`) KHÔNG chữa được: dấu sao khớp cả chuỗi rỗng nên nó bỏ đúng hai số id. | Ràng theo claim **BẤT BIẾN**, không theo tên: script danh tính tin hai chủ thể KHỚP ĐÚNG — hình theo tên và hình `repo:<owner>@<ownerId>/<name>@<repoId>:ref:…` — và GCP ràng `assertion.repository_id` + `assertion.repository_owner_id` thay vì `assertion.repository`. Hình theo tên giữ lại vẫn an toàn vì từ 15/07/2026 GitHub áp hình bất biến cho mọi repo mới tạo, đổi tên hay chuyển chủ, nên chỉ repo có trước mốc đó và chưa bao giờ đổi tên mới phát được hình theo tên. Cùng họ: pool Workload Identity của GCP chỉ cho ĐÚNG một `principalSet` theo attribute mạo danh service account (trước đợt này là cả pool), và federated credential của Azure được `update` + dọn credential của nhánh đã xoá. `tests/identity-script.test.ts` khẳng định không chuỗi chủ thể nào chứa ký tự đại diện |
| **T15** | **Nghe lén hoặc MITM đường service → PostgreSQL** [NEW v4.12, Plan #64] | Kẻ ở giữa đường mạng tới database đọc mật khẩu role, dữ liệu tenant chưa mã hoá, hash khoá SDK; hoặc một chuỗi kết nối mang tham số TLS âm thầm hạ xác thực chứng chỉ | `UDP_DB_TLS_MODE` (env-schema) mặc định `verify-full`: CA của Supabase ghim trong mã + `rejectUnauthorized`, ở cả ba đường mở kết nối (Prisma, kênh `LISTEN`, pg-boss). Tham số TLS trong chuỗi kết nối: `sslmode` bị gỡ, các tham số còn lại (`ssl`, `sslcert`, `sslkey`, `sslrootcert`, `sslnegotiation`) làm tiến trình dừng lúc khởi động, vì `pg` để chuỗi kết nối ghi đè cấu hình. `disable` chỉ hợp lệ với host nội bộ (localhost, tên một nhãn, `*.svc`, `*.cluster.local`), host khác ném lúc khởi động — chặn kịch bản biến môi trường của cụm rò sang một shell trỏ Supabase. Cụm kind và máy công khai đặt `disable` vì postgres kèm cụm không có SSL: giới hạn ở §16; **[v4.12, Plan #65]** bù bằng NetworkPolicy `postgres-clients` - chỉ năm client của namespace `udp` tới cổng 5432, đo ở cả kind lẫn k3s |

### 12.2 Bốn tầng cô lập tenant

```
Tầng 1 — Ứng dụng:  ProjectMember + ma trận quyền; mọi truy vấn kèm điều kiện project_id
                    Bất biến I10 quét toàn bộ route để không route nào quên middleware

Tầng 2 — Dữ liệu:   DEK riêng từng project; SDK key gắn cứng (project, environment)
                    Postgres role udp_s1/s2/s3 + GRANT theo bảng, cưỡng chế ma trận
                    writer của §1.2 ở tầng database chứ không phải ở code review (I22)

Tầng 3 — Cluster:   Namespace riêng cho từng (project, environment)
                    + NetworkPolicy default-deny + ResourceQuota + LimitRange
                    [v4] Thêm một namespace hệ thống `udp-system` cho tooling
                    cluster-scoped (Istio control plane, operator, Argo Rollouts).
                    Workload của tenant KHÔNG có quyền đọc namespace này.
                    [v4.12, Plan #61] Namespace `udp-build` cho CI chạy trong
                    cluster (Jenkins, Tekton, Drone): SA `udp-builder` chỉ được
                    xin token của CHÍNH nó, LimitRange, NetworkPolicy chặn
                    ingress, không bí mật nền tảng nào. Ngoại lệ có chủ đích:
                    BuildKit không root cần seccomp/AppArmor `Unconfined` (mẫu
                    Kubernetes chính thức của BuildKit) ⇒ Kyverno/Gatekeeper
                    miễn trừ namespace này, như `udp-system`.

Tầng 4 — Cloud:     Với BYOC, mỗi project chạy trên tài khoản cloud RIÊNG của developer
                    → cô lập mạnh nhất, và cũng là lập luận bảo mật của mô hình BYOC
```

**Quyền của control plane trong cluster tenant [NEW v4 — ADR-06]: ba ServiceAccount, không phải một.**

ADR-01 dựa hoàn toàn vào bất biến "ba bên ghi vào cluster nhưng không bao giờ cùng một loại đối tượng" (§1.2, I25). Nếu cả ba dùng chung một ServiceAccount, bất biến đó chỉ được bảo đảm bằng **kỷ luật lập trình**: một dòng code sai là Service 3 sửa được `spec.template` và hai control loop đánh nhau, đúng thứ ADR-01 sinh ra để chặn. Tách thành ba SA thì **API server từ chối**, và audit log của chính API server trở thành bằng chứng kiểm được thay vì một lời hứa.

| ServiceAccount (trong `udp-system`) | Bên dùng | Được phép | **Cố tình không được phép** |
| ----------------------------------- | -------- | --------- | --------------------------- |
| `udp-workload` | Service 1 (§8.3) | `deployments`, `rollouts`, `services`, `configmaps`: get/list/watch/create/update/patch — chỉ trong namespace của environment. **[v4.11, Plan #51, D-P39]** Thêm `analysistemplates` (Argo) và `canaries` (Flagger): S1 là bên ghi SPEC của mọi đối tượng giao hàng | **Không** `patch` trên `virtualservices`/`trafficsplits`; **không** subresource `rollouts/promote`. S1 không thể chạm đường traffic |
| `udp-traffic` | Service 3 (§7.3) | `virtualservices`, `trafficsplits`, ingress: create/update/patch; `rollouts`: get + **[v4.11, Plan #51, D-P39]** subresource `rollouts/status`: patch — promote, promote-full, abort, retry đều là patch lên `status` (đúng các patch `kubectl argo rollouts` gửi; bản trước ghi `rollouts/promote|abort|retry`, những subresource CRD của Argo không có); `canaries`: get; `services/proxy`: get trên mọi service trong `udp-system` (**[v4.12, Plan #68, D-P60]** — bản trước ghi "chỉ trên service của nguồn metrics", sai với mã: bootstrap không thắt được bằng `resourceNames` vì lúc bootstrap chưa biết tên Service của adapter; chiều âm đã đo: `traffic` gọi Service ngoài `udp-system` bị API server trả 403) | **Không** `patch` trên `deployments`, **không** `patch` trên `rollouts` (chỉ subresource). Nên S3 không thể sửa `spec.template` kể cả khi có bug |
| `udp-tooling` | Domain adapter chạy trong worker của S1 (§8.2, §8.6) | Helm release, CRD, operator CR trong `udp-system`; `secrets` **chỉ** trong `udp-system` (khoá của agent, Plan #31); CR theo namespace env | **Không** đụng `deployments` của workload tenant, **không** đụng đối tượng traffic |

> **[v4.12, Plan #61 61d-2b-1] Một quyền KHÔNG do UDP cấp, và nó quan trọng vì đúng điều đó.** Đường kiểm
> token của ba CI chạy trong cụm (§8.3) đọc `/.well-known/openid-configuration` và `/openid/v1/jwks` của
> API server bằng `udp-tooling`. Quyền ấy đến từ ClusterRole `system:service-account-issuer-discovery` của
> **chính Kubernetes**, mà ClusterRoleBinding **mặc định** của nó buộc vào nhóm `system:serviceaccounts` —
> nên mọi ServiceAccount trong cụm đều có, kể cả ba SA ở bảng trên. UDP **không cấp** nó và cũng **không thu
> hồi được** nó: `cluster/bootstrap.ts` không có một dòng nào về nó, và bảng trên chỉ khai những gì Role do
> UDP tạo mở ra. Viết ra đây vì nó là lý do lối JWKS-của-cụm không phải bootstrap lại cụm nào, và vì một
> lượt phân tích audit log của API server sẽ thấy hai lời gọi `get` mà bảng trên không giải thích.
> `packages/design-lint/tests/cluster-bootstrap.test.ts` chốt rằng bootstrap vẫn không cấp quyền đó.

Cả ba đều **không** có: `secrets` ngoài namespace của mình (ngoại lệ duy nhất **[v4.11, D-P26]**: `udp-tooling` được `get/update/patch` đúng Secret `udp-registry-pull` ở namespace environment — `resourceNames`, không `create`/`list`/`delete`), `escalate`/`bind` (leo thang RBAC), `pods/exec` (vào shell container của tenant — không luồng nào ở §8 cần), và không dùng wildcard `*` ở bất kỳ verb hay resource nào.

> **[v4.12, Plan #61 61d-3b] Một bản `udp-registry-pull` nữa, ở `udp-system` — và nó KHÔNG nới quyền nào.**
> `ImageValidatingPolicy` khai `credentials.secrets: ["udp-registry-pull"]`, và Kyverno tìm Secret đó bằng lister
> của chính nó với **namespace của Kyverno** làm mặc định; hai release Kyverno là cluster-scoped nên namespace đó
> là `udp-system`. Bản ở namespace environment policy không thấy. Nên `syncRegistryPullSystem` ghi thêm một bản ở
> `udp-system` — bằng quyền `secrets` mà `udp-tooling` **đã có** ở chính namespace của nó (`TOOLING_SYSTEM_RULES`),
> không thêm một verb nào vào bảng trên.
>
> Hai namespace đi bằng hai verb khác nhau vì hai quyền khác nhau: ở namespace environment là `patch` trên một
> Secret mà bootstrap đã tạo rỗng; ở `udp-system` là **`apply`** với thân đầy đủ, vì bootstrap không tạo Secret này
> và bootstrap chỉ chạy lúc PROVISION hay lúc thêm environment — thêm nó vào bootstrap thì cụm đang chạy không bao
> giờ nhận. Phạm vi lộ bí mật không rộng ra: trong `udp-system` chỉ `udp-tooling` đọc được Secret, và nó đã đọc
> được chính những khoá ấy ở mọi namespace environment. Thiếu bản này thì bốn registry dùng `pushAuth: basic`
> (Harbor, Nexus, Artifactory, Docker Hub) kéo chữ ký bằng danh tính vô danh và policy không kiểm được gì.
>
> **Quyền mà UDP CỐ Ý không xin:** nhóm `policies.kyverno.io`. Policy đi vào cụm bằng `customPolicies` của chart
> (§5.5), nên `udp-tooling` không cần ghi CR nào của Kyverno — và không xin thì cũng không phải bootstrap lại cụm
> đang chạy.

> **Hệ quả với ADR-06:** `POST /internal/clusters/:id/token` nhận thêm tham số `audience` để biết cấp token của SA nào. Service 3 chỉ xin được `udp-traffic`; nếu nó xin `udp-workload` thì Service 1 từ chối, vì danh tính bên gọi đã được xác định bằng `TokenReview` (T12). **[v4.12, Plan #65]** `TokenReview` chưa làm (D-P39): route cấp CHỈ `traffic` cho mọi bên gọi, nên luật này được giữ bằng cấu trúc chứ không bằng danh tính. **[v4.12, Plan #66]** Ở lớp mạng, chỉ pod Service 3 tới được route này. **[v4.12, Plan #67]** Service 1 nay xác định bên gọi bằng `TokenReview` và chỉ nhận `pd-controller` ở route này; route vẫn cấp CHỈ `traffic` - chưa có bên gọi thứ hai cần SA khác (D-P59). ServiceAccount của ba service trên CHÍNH cụm UDP (không phải cụm khách): `core-backend` (đọc, cộng `tokenreviews: create`), `flag-service` (`tokenreviews: create`), `pd-controller` (không quyền nào, không gắn token mặc định - chỉ token chiếu).

---

## 13. Testing Strategy

Phần này không có trong v2. Hội đồng gần như chắc chắn sẽ hỏi *"bạn kiểm thử bằng cách nào"*, và nhiều bất biến trong thiết kế trên chỉ có giá trị nếu có test cưỡng chế chúng.

### 13.1 Kim tự tháp kiểm thử

| Tầng | Công cụ | Phạm vi | Chạy ở đâu |
| ---- | ------- | ------- | ---------- |
| **Unit** | Vitest | Thuật toán thuần: `evaluateFlag`, `bucketOf`, `validateAndOrder`, `decide`, `redact` | CI mỗi commit, < 30s |
| **Integration** | Vitest + PostgreSQL thật trên một **database dùng-một-lần** của chính nền tảng đang dùng (sai lệch có chủ đích so với Testcontainers — xem §13.5) | Repository, transaction, optimistic lock, **lease + fencing**, outbox và con trỏ `config_version`, `GRANT` theo Postgres role | CI mỗi commit. Mục tiêu < 5 phút cho phần test; đo 12/09/2026: job 5 phút 20 giây gồm ~1,5 phút cài đặt, migrate và seed, ~3,7 phút test (`flag-service` 220s là đường dài nhất), round trip 71ms từ runner tới database ở cùng vùng — **[v4.12, Plan #63]** mục tiêu 5 phút là của bộ test tháng 9; bộ test của Plan #62 cần ~64 phút trên CI (ước từ số đo, §13.5; số thật ở sổ nợ `ci-github-green`) — số đo đầy đủ ở §13.5 |
| **Adapter contract** | Vitest + emulator AWS (Moto) + kind | **Hai** bộ test chung: một cho Domain Adapter (deploy, day-2, capability), một cho Cloud Adapter (tra cứu, tag, quota, preflight) — mỗi adapter cùng loại phải qua đúng bộ của loại mình | CI hằng đêm |
| **Crash matrix** | Vitest + emulator AWS (Moto) + kill tiến trình | Lưới K1–K10 (§4.5) chạy tự động cho **mọi** Cloud Adapter: giết worker ở từng điểm, khẳng định không tạo trùng và không kẹt trạng thái. Đây là cổng chặn hồi quy của C3; E15 là phép đo một lần dùng chính lưới này | CI hằng đêm, ~15 phút |
| **End-to-end** | Playwright + kind cluster | Luồng đầy đủ: tạo project → cấu hình domain → deploy → bật flag → rollout → auto-rollback | CI hằng đêm, ~20 phút |
| **Fault injection** | Kịch bản riêng | Bơm lỗi có chủ đích để chứng minh auto-rollback thật sự hoạt động | Thủ công + trước mỗi lần demo |
| **Load / benchmark** | k6, autocannon | Số liệu cho §14 | Khi cần đo |

### 13.2 Bộ test hợp đồng dùng chung cho adapter

Điểm mấu chốt của luận điểm pluggable: **mọi adapter cùng loại phải qua đúng một bộ test**. Nếu một adapter mới qua được bộ test này mà không phải sửa gì bên ngoài, thì kiến trúc pluggable được chứng minh bằng thực nghiệm chứ không phải bằng lời.

```typescript
// tests/contract/domain-adapter.contract.ts
/**
 * [v4.10] Trước v4.10 `AdapterFixture` được dùng ở đây mà chưa từng được định nghĩa.
 *
 * Luật của nó: **khai rỗng thì phép kiểm ĐẢO CHIỀU, không biến mất.** `externalHosts: []`
 * nghĩa là *mọi* lời gọi ra ngoài là đỏ; `quotaDimensions: []` nghĩa là adapter *phải*
 * chạy được với quota toàn 0 **và** không được tiêu thụ chiều nào. Không có luật này thì
 * một fixture rỗng là cách rẻ nhất để làm cả bộ hợp đồng xanh.
 */
interface AdapterFixture {
  validConfig: DomainToolConfig;
  invalidConfigs: readonly DomainToolConfig[];
  externalHosts: readonly string[];
  quotaDimensions: readonly (keyof ResourceQuota)[];
  /** Prefix nhãn bỏ qua khi so drift — mỗi cái PHẢI kèm lý do, để danh sách không mọc rêu */
  ignoredLabelPrefixes: readonly { prefix: string; reason: string }[];
  /** Cách sửa tay trên cluster để chiều (a) của I32 có đối tượng */
  driftMutations: readonly {
    name: string;
    apply: (c: KubernetesClient) => Promise<void>;
  }[];
}

export function runDomainAdapterContract(
  adapter: DomainAdapter,
  fixture: AdapterFixture,
) {
  describe(`${adapter.domainType}:${adapter.toolId}`, () => {
    it("deploy rồi healthcheck phải trả healthy", async () => { /* ... */ });

    it("deploy hai lần với cùng config là idempotent", async () => { /* ... */ });

    it("teardown sau deploy dọn sạch tài nguyên", async () => { /* ... */ });

    it("teardown khi chưa deploy KHÔNG được ném lỗi", async () => { /* ... */ });

    it("configSchema từ chối config không hợp lệ", async () => { /* ... */ });

    it("khai báo capability nhất quán với binding trả về khi deploy", async () => {
      const res = await adapter.deploy(ctx, fixture.validConfig);
      // [v4.10] `provides` là `{ id, version, exclusive? }[]`, không phải `string[]`.
      // Bản cũ so `string[]` với `object[]` nên nó **không bao giờ xanh được** — một
      // phép kiểm không thể xanh và một phép kiểm không tồn tại che chấn như nhau.
      expect(res.data.map((b) => b.id).sort())
        .toEqual(adapter.capabilities.provides.map((p) => p.id).sort());
    });

    it("chỉ tạo tài nguyên trong namespace của environment", async () => { /* ... */ });

    it("từ chối khi config vượt quota", async () => { /* ... */ });

    it("không ghi credential hay secret ra log", async () => { /* ... */ });

    // ---- [v4] Day-2, bắt buộc vì §5.2 định nghĩa ba hàm này ----

    it("upgrade rồi healthcheck phải trả healthy", async () => { /* ... */ });

    it("upgrade thất bại KHÔNG được đổi adapter_version", async () => {
      // Nếu đổi, detectDrift() sau đó so với bản sai và báo trôi giả mãi mãi
    });

    it("detectDrift trả false ngay sau deploy", async () => {
      // Trôi giả ngay sau khi cài nghĩa là hàm so sánh sai chuẩn hóa,
      // và người dùng sẽ học cách bỏ qua cảnh báo trôi
    });

    it("detectDrift trả true sau khi sửa tay tài nguyên trên cluster", async () => { /* ... */ });

    it("onDependencyChanged cập nhật cấu hình theo binding mới", async () => {
      // Đổi endpoint của capability mà adapter này `requires`,
      // khẳng định cấu hình thật trên cluster trỏ sang endpoint mới
    });

    it("mọi HTTP ra ngoài đi qua ctx.fetch, không dùng fetch toàn cục", async () => {
      // Chặn fetch toàn cục trong test; adapter gọi nó là fail.
      // Đây là cách cưỡng chế egress guard của T11 ở tầng test
    });
  });
}
```

**Bộ hợp đồng thứ hai — cho Cloud Adapter [NEW v4]:** bộ trên là hình dạng của Domain Adapter (deploy, healthcheck, teardown). Cloud Adapter có hợp đồng **khác hẳn**, và vì C3 tuyên bố chính hợp đồng đó nên nó phải được cưỡng chế bằng test dùng chung, không phải bằng lời:

```typescript
// tests/contract/cloud-adapter.contract.ts
/**
 * [v4.10] `LocalStackOrReal` được đổi tên thành `CloudContractEnv` và định nghĩa thật.
 *
 * Tên cũ nói môi trường chỉ có hai lựa chọn, trong khi điều làm bộ này là HỢP ĐỒNG chứ
 * không phải một script đo là: cả bốn thứ dưới đây đều là cổng. `control` là cửa hậu tác
 * động ngoài luồng (xoá tag, xoá tài nguyên, bơm lỗi) — trên emulator AWS (Moto) nó là SDK cloud
 * thật, nên thân test không đổi một dòng khi đổi môi trường.
 */
interface CloudContractEnv {
  readonly driver: "in-process" | "child-process";
  readonly ledger: () => Ledger;
  readonly control: CloudControl;
  /** Hằng số kỳ vọng VIẾT TAY — không suy từ `steps.length` của chính adapter */
  readonly fixture: CloudFixture;
}

export function runCloudAdapterContract(
  adapter: CloudAdapter,
  env: CloudContractEnv,
) {
  describe(adapter.providerId, () => {

    it("mọi ResourceStep khai lookupBy và đường đó thật sự tìm được tài nguyên", async () => {
      // Tạo tài nguyên, rồi gọi lookup() và khẳng định tìm thấy đúng nó.
      // Adapter khai "tag" mà API không gắn được tag lúc tạo là fail — đây là
      // cách bắt lỗi ADR-08 quy tắc 1 bị vi phạm âm thầm.
    });

    it("lookupById tìm được tài nguyên SAU KHI tag bị xóa", async () => {
      // Tạo, xóa tag udp.key, rồi lookup() phải trả null còn lookupById() phải
      // vẫn tìm thấy. Đây là điểm crash K8 của §4.5.
    });

    it("create() gắn đủ tag bắt buộc TRONG CÙNG lời gọi tạo", async () => {
      // [v4.10] BỐN khoá bắt buộc + `udp.ttl` CHỈ khi project có `expires_at`.
      // Đòi đúng 5 khoá làm project `expiry_action = WARN` không đặt `expires_at`
      // — mặc định của BYOC, hoàn toàn hợp lệ — hoặc đỏ, hoặc buộc gắn một tag bịa.
      // Kiểm bằng cách đọc lại tài nguyên ngay sau create(), trước mọi lời gọi khác.
      // Nếu adapter gắn tag bằng một lời gọi TagResource riêng, test này fail —
      // vì lời gọi riêng đó tạo ra một cửa sổ crash mới (§4.5 quy tắc 1).
    });

    it("delete() với tài nguyên đã biến mất KHÔNG được ném lỗi", async () => {
      // NOT_FOUND = thành công. Compensation chạy lại phải idempotent.
    });

    // ---- Ma trận khôi phục K1 tới K10 (§4.5) — bằng chứng của C3, chạy tự động ----
    describe.each(CRASH_POINTS)("khôi phục tại %s", (point) => {
      it("không tạo trùng và không kẹt ở CREATING", async () => {
        // Chạy runner tới điểm kill, giết tiến trình, khởi động lại, rồi khẳng định:
        //  (a) listTaggedResources() trả về ĐÚNG số tài nguyên mong đợi
        //  (b) mọi hàng trong sổ ở READY hoặc DELETED, không hàng nào kẹt CREATING
        //  (c) không tài nguyên nào mang tag udp.project mà thiếu hàng trong sổ
      });
    });

    it("teardown xóa tài nguyên K8S_MANAGED TRƯỚC network", async () => {
      // Tạo Service LoadBalancer trong cluster, teardown, khẳng định thứ tự lời gọi
      // và khẳng định DeleteVpc chỉ được gọi sau khi ELB/ENI đã biến mất.
      // Không có test này thì lỗi chỉ lộ ra khi hóa đơn về.
    });

    it("adapter reject khi vượt quota TRƯỚC khi gọi SDK cloud", async () => {
      // Vượt quota mà đã gọi cloud rồi mới reject nghĩa là đã tiêu tiền của khách.
    });

    it("preflight khai đúng confidence và không báo ok khi thiếu quyền", async () => {
      // Với credential thiếu quyền có chủ đích, khẳng định ok = false và
      // missingPermissions chứa đúng quyền đã gỡ. Adapter khai "exact" mà thực chất
      // đoán là fail — §4.2 phân biệt exact và heuristic là để trung thực, không phải để trang trí.
    });
  });
}
```

> **Vì sao ma trận K1–K10 phải nằm trong bộ hợp đồng chứ không chỉ trong E15:** E15 là **phép đo một lần** để viết vào luận văn; bộ hợp đồng là **cổng chặn hồi quy** chạy mỗi đêm cho mọi adapter, gồm cả adapter viết sau khi đã đo. Nếu chỉ có E15 thì Cloud Adapter thứ ba có thể vi phạm hợp đồng mà không ai biết, và tuyên bố "khung adapter cưỡng chế ngữ nghĩa thất bại" thành ra chỉ đúng với hai adapter đầu.

**Hai base class cũng phải qua bộ test này [v4]:** `HelmBasedAdapter` và `SaaSAdapter` (§5.2) được chạy contract test với một adapter con tối giản mỗi loại. `SaaSAdapter` là trường hợp đặc biệt quan trọng: nó **không deploy gì vào cluster**, nên các test "chỉ tạo tài nguyên trong namespace của environment" và "teardown dọn sạch tài nguyên" phải **định nghĩa được ý nghĩa** cho nó chứ không phải bỏ qua. Nếu bộ test phải nới lỏng để `SaaSAdapter` lọt, thì khung adapter đã gò ép, và **số lần phải nới lỏng chính là số liệu báo cáo ở E1** (§14) — đây đúng là "adapter cố ý không vừa khung" mà C3 cần.

### 13.3 Các bất biến bắt buộc phải có test

Đây là những tính chất mà nếu vỡ thì hệ thống sai một cách âm thầm — loại lỗi khó phát hiện nhất khi demo.

| # | Bất biến | Cách kiểm |
| - | -------- | --------- |
| I1 | **Bucket ổn định khi tăng %** — nâng 10% → 20% chỉ *mở rộng* nhóm, người đang thấy vẫn tiếp tục thấy | Property-based test với 100 000 userId ngẫu nhiên: tập ở 10% phải là tập con của tập ở 20% |
| I2 | **Sticky theo user** — cùng user + cùng flag + cùng salt luôn ra cùng kết quả | Chạy 1 000 lần, khẳng định kết quả không đổi |
| I3 | **Salt khác nhau ⇒ nhóm khác nhau** — hai rule 10% không chọn cùng một nhóm người | Đo độ chồng lấn giữa hai tập, kỳ vọng ≈ 1% chứ không phải 100% |
| I4 | **`udp-driven` không sinh khối `analysis`** (ADR-01) | Test tích hợp đọc CR đã sinh, khẳng định `spec.strategy.canary.analysis` là `undefined`. **[v4.11, Plan #51]** Kiểm trên đối tượng SAU khi merge patch áp lên một `Rollout` vốn CÓ `analysis` (session tool-driven trước đó) — bản dựng gửi `analysis: null` (`delivery.test.ts`, và qua HTTP ở `rollout-service-level.integration.test.ts`) |
| I5 | **`tool-driven` không bị Service 3 ghi đè** | Chạy reconciler 10 vòng trên CR tool-driven, khẳng định không có API ghi nào ngoài đọc status. **[v4.11, Plan #51]** `service-level.integration.test.ts`: 10 vòng trên `Rollout` tool-driven đang chạy tới DONE và trên `Canary` của Flagger — cụm giả ghi lại mọi lời ghi kèm identity: 0; lời ghi duy nhất là promote-full khi NGƯỜI DÙNG bấm |
| I6 | **Không hai reconciler cùng promote** | Chạy 3 replica song song trên cùng session, khẳng định đúng một sự kiện PROMOTE mỗi bậc. **[v4.2]** Ba reconciler với ba `workerId` trên cùng pool `udp_s3`, cả `reconcileOne` một session lẫn `tick()` trên nhiều session — loại trừ nằm ở hàng khoá, không ở tiến trình |
| I7 | **`hasData = false` không bao giờ dẫn tới PROMOTE** | Mock MetricsProvider trả `hasData: false`, khẳng định quyết định là HOLD. **[v4.2]** Kiểm ở hai tầng: `decide()` thuần với `hasData: false` kèm số đọc được là "0 lỗi", và reconciler thật qua ba vòng đo không có series — traffic đứng yên, không event nào. **[v4.4]** Thêm trước bậc đầu: probe pha 2 không thấy lưu lượng mang nhãn `ff` ⇒ HOLD, KHÔNG PATCH (executor đếm lời gọi = 0), quá `labelWaitSeconds` ⇒ FAILED/EXPIRED không PATCH, không DeploymentEvent (`label-gate.integration.test.ts`) |
| I8 | **Provision resume được** — kill worker giữa chừng rồi khởi động lại | Testcontainers: kill process ở state `CLUSTER`, khởi động lại, khẳng định không tạo lại VPC đã có |
| I9 | **Compensation dọn đúng thứ tự ngược** | Ép fail ở bước cuối, khẳng định thứ tự lời gọi teardown |
| I10 | **Mọi route có `:projectId` đều qua `requireProjectRole`** | Test quét bảng route, so với danh sách route được miễn trừ tường minh — bảo vệ khỏi việc quên middleware khi thêm route mới |
| I11 | **`CLIENT` key không bao giờ nhận userId thô** | Snapshot test payload, khẳng định không chứa chuỗi userId của fixture. **[v4.6]** Áp cho mọi response OFREP: không userId của rule, không `ruleId`, `condition`, `bucketSalt`, không id environment |
| I12 | **`redact()` che mọi khóa nhạy cảm**, **[v4.9]** kể cả `secretKey` | Property-based test trên object lồng nhau sinh ngẫu nhiên. **[v4.9]** Thêm một phép quét TOÀN BỘ database, log của CẢ HAI service và `idempotency_keys` theo mẫu chung của token (`udp_sk_`/`udp_ck_` + envSlug + 64 hex, suy từ chính hàm sinh token): plaintext SDK key không nằm ở chỗ nào trong số đó |
| I13 | **[v4.10] Đồ thị capability của MỘT TỔ HỢP ĐÃ CHỌN không có chu trình** | **Hai** phép tách rời. (a) Test thuật toán: `topoSort` trên đồ thị **dựng tay** — chu trình 2 đỉnh, 3 đỉnh, tự-vòng, và ca `chosen` thiếu khoá (D-10). (b) Test registry: mọi tổ hợp **hợp lệ** sinh ra một đồ thị không chu trình. Bản cũ chạy `topoSort` trên **toàn bộ registry**, và sai theo hai chiều cùng lúc: 16 adapter thật không bao giờ có chu trình nên test **luôn xanh bất kể `topoSort` đúng hay sai**, còn topo sort cả registry lại cho chu trình **GIẢ** vì Flagger và Argo Rollouts không bao giờ cùng được chọn |
| I14 | **`environment` không rò rỉ** — SDK key của `dev` không đọc được cấu hình `prod` | Test tích hợp trực tiếp **[v4.6]** Cả OFREP: cùng context, khoá dev nhận kết quả theo cấu hình dev, không chịu rule hay bật/tắt của prod (flag thuộc project nên có mặt ở mọi env — "không thấy" không phải phép thử đúng) **[v4.9]** Cả `/sdk/stats`: báo cáo gửi bằng khoá của `dev` chỉ cộng vào hàng stats của `dev`, và một `flagKey` chỉ tồn tại ở project khác đi vào `ignored` chứ không tạo hàng nào |
| I15a | **Hệ thống tự hội tụ dù tầng delta sai** (đối chiếu bằng `config_hash`; `config_version` chỉ là số đếm chứ không phải checksum — §1.4, ADR-05) | Chủ động xóa một dòng khỏi `ConfigChangeLog`, hoặc bơm một delta hỏng; khẳng định replica phát hiện **hash lệch** — không chỉ version, vì delta sai nội dung nhưng đúng số vẫn qua được nếu chỉ so version — rồi vứt cache và **hội tụ về đúng cấu hình**. Không cần dàn dựng chạy đua — đây là test dễ viết nhất trong nhóm |
| I15b | **Thứ tự `config_version` trùng thứ tự commit, không có hổng vĩnh viễn** | Mở transaction T1 (khóa hàng `Environment`, nhận version n) nhưng chưa commit; mở T2 cùng environment và khẳng định nó **bị chặn** ở bước khóa hàng cho tới khi T1 commit; sau đó T2 nhận đúng n+1. Chạy vòng poll giữa hai mốc và khẳng định replica không bao giờ thấy n+1 trước n. Đây là toàn bộ lý do v4 bỏ `xid8`: bảo đảm đến từ row-lock giữ tới commit chứ không từ kiểu dữ liệu con trỏ |
| I15c | **Áp N delta cho ra đúng snapshot tại cùng version** | Property-based: sinh chuỗi thao tác ngẫu nhiên trên flag, so trạng thái sau khi áp delta với snapshot đọc trực tiếp — phải bằng nhau từng bit. **[v4.3]** `track`/`untrack` đi cùng đường, kiểm bằng ví dụ chứ không bằng sinh ngẫu nhiên: payload outbox bằng `trackedFlags` của snapshot đọc trực tiếp; poller và SSE áp delta `trackedFlags` ra đúng hash; hash có tập tracked được ghim bằng số (thứ tự không đổi hash); sắp `COLLATE "C"` trùng phép so của JS kể cả với key có `-`. Kill-switch của S3 tính hash và delta bằng CÙNG `@udp/flag-snapshot` với S2, và test S3 khẳng định S2 khởi động lại phục vụ đúng trọng số kill-switch đã ghi **[v4.6]** Chuỗi thao tác gồm ghi lên flag DRAFT (`flagAbsent`) và DRAFT → ACTIVE (entry xuất hiện) **[v4.7]** Phía provider: tích hợp với Service 2 thật (`CHANGEFEED_MODE=delta`) — chuỗi ghi qua route thật (DRAFT, kích hoạt, rule, env, `track`) ⇒ cache của provider bằng `/sdk/config` cùng version cả nội dung lẫn hash, trên CÙNG một stream (không mở lại, không RESYNC) **[v4.9]** Chuỗi thao tác gồm cả tạo/sửa/xoá segment (`segment` / `segmentAbsent`) và `sdkkey.revoked` (`changes: []` — version tiến, hash không đổi) |
| I16 | **Lease hết hạn đúng lúc và session được nhận lại** | Kill worker đang giữ lease; khẳng định sau `leaseSeconds` có worker khác `claim` thành công, và không worker nào claim được trước thời điểm đó |
| I17 | **Fencing chặn được worker tỉnh muộn** | Mô phỏng: worker A claim, tạm dừng; worker B claim sau khi lease hết; A tỉnh dậy và ghi ⇒ khẳng định lời ghi của A **bị từ chối** vì `version` đã đổi. **[v4.3]** Kill-switch không đi qua S2 nên không có `If-Match`: chốt nằm ở database — `updateIfVersion` chạy TRONG transaction kill-switch, 0 hàng ⇒ lùi cả `serve` lẫn `config_version` (test `dependency-down`: "worker tỉnh muộn") |
| I18 | **Con trỏ hết hiệu lực thì fallback về snapshot** | Xóa toàn bộ `ConfigChangeLog` cũ hơn con trỏ của replica; khẳng định replica phát hiện và tự lấy snapshot đầy đủ thay vì im lặng bỏ qua |
| I19 | **Transaction dài không chặn được đường lan truyền** | Mở một transaction dài 60 giây ở bảng khác (pg-boss, provisioning); đổi flag ở một environment; khẳng định thay đổi vẫn tới được SDK trong vòng 1 giây. Đây là tình huống mà con trỏ `xid8` của v3.2 sẽ đứng im vì `pg_snapshot_xmin` bị transaction dài giữ lại, còn con trỏ `config_version` thì không liên quan. **[v4.1]** Test giữ transaction dài MỞ suốt lúc kiểm (tính chất là "trong lúc", không phải "bao lâu"), đo cả đường `NOTIFY` lẫn đường vòng poll. **[v4.2]** Kèm một chốt cấu trúc để thời gian tường không che hồi quy về số round trip (RTT đổi theo nơi chạy: 0,3s ở máy dev, ~2s nếu runner cách database 220ms): ở `CHANGEFEED_MODE=snapshot`, một `tick()` của watcher với đúng một environment đổi dùng **đúng 2 truy vấn** trên client của S2 — một đọc `config_version`/`config_hash` của mọi environment đang giữ (tầng 1), một câu lệnh nạp snapshot (§6.3) — và test đếm bằng sự kiện `query` của Prisma. Khẳng định "trong vòng 1 giây" giữ nguyên là nội dung của bất biến |
| I20 | **Thứ tự khóa nhất quán — không deadlock** | Chạy 50 transaction đồng thời sửa flag khác nhau trong cùng một environment; khẳng định không có deadlock và `config_version` tăng đúng 50 |
| I21 | **Cache chặn được bão snapshot** | 200 client đồng thời phát hiện version lệch; khẳng định số truy vấn tới database là **1**, không phải 200. **[v4.2]** Một lần nạp là một câu lệnh (§6.3), nên "một truy vấn" là nghĩa đen, không phải "một lần nạp gồm nhiều truy vấn" |
| **I22** | **Ma trận writer được cưỡng chế ở tầng database, không phải ở code review** [v4] | Đọc `information_schema.role_table_grants` cho ba role `udp_s1`/`udp_s2`/`udp_s3` và so **từng ô** với bảng ở §1.2, gồm cả `GRANT` mức cột trên `RolloutSession`. Test fail khi có quyền thừa **hoặc** thiếu. Kiểm thêm bằng hành vi: kết nối bằng role `udp_s3` rồi thử `UPDATE feature_flags` và khẳng định database từ chối. **[v4.1]** Phủ cả hàm `SECURITY DEFINER` trong `public`: mọi hàm như vậy phải được khai, `EXECUTE` đúng role đã khai, và `PUBLIC` cùng các role của nền tảng (`anon`, `authenticated`, `service_role` nếu tồn tại) không có. **[v4.2]** Phủ cả ba lớp còn lại mà quyền trên bảng không nhìn thấy: (a) `pg_default_acl` của role tạo đối tượng trong `public` không có PUBLIC và ba role nền tảng — nếu có, mọi bảng tạo về sau tự mở; (b) ACL của schema `public` không cho PUBLIC hay ba role nền tảng USAGE, còn `udp_s1..3` thì có; (c) migration `public_schema_hardening` được chứng minh có tác dụng: test dựng hình dạng "project Supabase mới" (default privilege + USAGE + một bảng và một sequence mới trong `public`) trong transaction, chạy chính SQL của migration, khẳng định quyền mất, ROLLBACK — bỏ qua khi ba role không tồn tại, và nói rõ vì sao |
| **I23** | **Bên nhận side effect từ chối fencing token cũ** [v4] | Worker A claim session (version = 5), tạm dừng; worker B claim sau khi lease hết (version = 6) và promote; A tỉnh dậy gọi `PATCH /internal/rules/:id` với `If-Match: "<id>:5"`. Khẳng định Service 2 trả **412 Precondition Failed** và **không** đổi `serve.weights`. Bất biến này là thứ giữ cho ADR-05 đúng ở phía *bên kia* lời gọi mạng, chỗ mà optimistic lock của database không với tới |
| **I24** | **Không token nào vào cluster sống quá 1 giờ, và không cái nào chạm đĩa** [v4] | (a) Chạy luồng §8.3 rồi `grep` toàn bộ dump database và thư mục làm việc cho phần đầu của token, khẳng định không tìm thấy; (b) mock đồng hồ tiến 61 phút, khẳng định `ClusterAccess` xin token mới thay vì dùng lại; (c) khẳng định `expiresAt` trả về từ `POST /internal/clusters/:id/token` không bao giờ quá 1 giờ kể cả khi bên gọi xin dài hơn. **[v4.12, Plan #68]** Hạn thật và xin lại trước hạn đã đo trên API server thật (`test:real`, `token-request.real.test.ts`): `exp - iat` = 3600 giây, `now` tiêm vào quanh mốc `expiresAt - skew` ⇒ 1 rồi 2 lời gọi TokenRequest, cả hai token đều được nhận. **[04/12/2026, sổ nợ `I24-cluster` đóng]** Hai phép còn lại đã đo trên đường thật (bộ `test:real-db`: PROVISION đầy đủ trên database scratch, cluster là API server envtest thật, CI run `47258678396`, raw `docs/measurements/raw/I24-20261204-0447.json`): (a) 4 token đã cấp (ba identity + quản trị) quét 104 cột text/json của schema `public` và log Service 1 — 0 khớp ở mọi nơi, với canary trồng sẵn bị phép quét tìm thấy; (c) `expiresAt` của route bằng đúng `exp` của JWT (lệch 0 ms), `exp - iat` = 3600 giây, `workload`/`tooling` bị route từ chối 403 |
| **I25** | **Ba bên chạm K8s không bao giờ ghi cùng một loại đối tượng** [v4] | Bật audit log của API server trên cluster `kind`, chạy E2E đầy đủ, rồi phân tích log: nhóm theo `(user, resource, verb)` và khẳng định ba tập rời nhau đúng như §1.2 và §12.2. Kiểm cả chiều ngược: thử cho Service 3 `patch` một `Deployment` và khẳng định **API server** trả 403 — nếu chỉ code chặn thì bất biến này là lời hứa, không phải bảo đảm. **[v4.12, Plan #68]** Nửa "API server cưỡng chế" đã đo trên API server thật (`test:real`, `rbac.real.test.ts`): mọi ô "cố tình không được phép" của §12.2 đều bị từ chối, mọi ô bootstrap khai đều được cấp (SSAR), SSRR khẳng định không quyền thừa, lời gọi thật cho core/apps (403 đúng dạng RBAC), audit log mang đúng username của SA. Chưa đo: lượt deploy đầy đủ qua mã nghiệp vụ rồi nhóm audit theo `(user, resource, verb)` — xem sổ nợ `I25-cluster` |
| **I26** | **Local evaluation và OFREP cho cùng một kết quả** [v4] | Property-based: sinh ngẫu nhiên cấu hình flag (variant, rule, segment, distribution) và evaluation context, chạy qua `@udp/flag-evaluator` ở chế độ local và qua `POST /ofrep/v1/evaluate/flags`, khẳng định `ResolutionDetails` **giống hệt** từng trường, gồm cả `reason` và `variant`. Đây là điều kiện để ADR-03 không đánh đổi tính đúng lấy tính riêng tư. **[v4.6]** Mặt phẳng so là `Evaluation` của lõi chiếu xuống đúng các trường dây OFREP mang (`ofrepVisible` so với `fromOfrep`): reason, value, variant, errorCode, archived. Cấu hình đi qua route GHI thật; chỉ so khi hai phía ở CÙNG `configVersion`; phép so phải đi qua đủ TARGETING_MATCH, SPLIT, DEFAULT, DISABLED — không thì test rỗng **[v4.7]** Chạy thêm một lần với đường local là provider thật qua `OpenFeature.getClient()` (`getStringDetails`, chiếu `details` xuống cùng mặt phẳng) so với OFREP của Service 2 ở tiến trình con; bộ sinh và ví dụ cố định dùng chung ở `@udp/test-support` |
| **I27** | **Manual override luôn thắng và không bao giờ bị bỏ sót** [v4] | Ghi `RolloutEvent(is_intent = true)` trên session đang `PAUSED`, `IN_PROGRESS` và `PENDING`; khẳng định cả ba đều được reconciler nhặt trong ≤ `LOOP_INTERVAL_MS` và intent được xử lý **trước** phân tích metrics. Trường hợp `PAUSED` là bug thật của v3: SQL claim bỏ sót `PAUSED` nên lệnh RESUME/ROLLBACK trên session đang tạm dừng không bao giờ chạy |
| **I28** | **Thêm adapter không chạm file nào ngoài thư mục của nó** [v4 — bằng chứng của C2] | Job CI đọc `git diff --name-only` của commit và, nếu commit có thêm thư mục dưới `modules/<domainType>-adapter/`, khẳng định **mọi** file thay đổi đều nằm trong `modules/<domainType>-adapter/<toolId>/`. Fail build nếu không. Đây là thứ biến chỉ số "0 file" của §5.3 từ một phép đo thành một bảo đảm. Chạy kèm một test dương tính: thêm một adapter giả `dummy/noop` trong CI và khẳng định nó tự xuất hiện ở `GET /domains/catalog` mà không sửa gì. **[v4.11, Plan #50, D-P38] Hiện thực:** job `i28` (`pnpm --filter @udp/design-lint i28 --base … --head …`) trên mỗi push/PR; định nghĩa "thư mục tool" là một hàm của `@udp/design-lint/adapter-commit` mà E1 dùng lại; luật tính cả tài liệu, test và hai phía của rename; commit merge bỏ qua; commit mà cây chưa có module cổng là commit trước cổng (liệt kê, không chặn). Nửa dương tính: `noop-logger` trong `domain-catalog.integration.test.ts` |
| **I29** | **Đồng bộ `DomainCatalog` không bao giờ xóa hàng** [v4; **[v4.12, Plan #64]** viết lại theo mã] | `syncDomainCatalog` với bản khai đã bỏ một domain: hàng vẫn còn với `is_available = false`, không bị xoá; khai lại thì bật lại; bản khai rỗng bị từ chối. Gọi bằng role service ⇒ database từ chối `42501` — mạnh hơn câu cũ "không endpoint HTTP nào ghi", vì database cưỡng chế chứ không phải code tránh. Sau seed, catalog có đủ bản khai (`catalog-seeded.test.ts`, đỏ trên database mới dựng khi seed bỏ bước đồng bộ). Lúc khởi động: adapter khai domain không có hoặc đã tắt ⇒ không khởi động (`REGISTRY_CATALOG_MISMATCH`). Chiều ngược không được kiểm (§16) |
| **I30** | **Kill-switch của S3 hoạt động khi S2 chết, và chỉ khi đó** [v4] | (a) Tắt Service 2, kích hoạt rollback FLAG_LEVEL: khẳng định S3 retry tới `rollbackRetrySeconds` rồi ghi thẳng `flag_targeting_rules.serve` theo đúng kỷ luật ADR-05, đặt `fail_reason = DEPENDENCY_DOWN` và tăng `udp_rollback_blocked_total`; bật S2 lại và khẳng định replica của nó hội tụ về đúng giá trị mà S3 đã ghi. (b) Chiều ngược lại quan trọng hơn: khi S2 **còn sống**, kết nối bằng role `udp_s3` và thử `UPDATE flag_targeting_rules SET priority = ...` — khẳng định **database từ chối**, vì `GRANT` chỉ mở đúng cột `serve`. Ngoại lệ writer phải hẹp đúng bằng nhu cầu, và độ hẹp đó do Postgres cưỡng chế chứ không do code. **[v4.2]** Phần (b) đã có test dưới `udp_s3` thật (I22, lease test: không sửa được cột cấu hình rollout lẫn `users`). **[v4.3]** Phần (a) đã có test đầu cuối (`dependency-down.integration.test.ts`): executor trỏ vào cổng chết, kill-switch ghi `serve` về baseline qua `udp_s3` thật, `config_version` +1, outbox `rule.ramped`, hash khớp snapshot, `updated_at` được đẩy, rồi Service 2 khởi động lại phục vụ đúng giá trị đó qua `/sdk/config`; worker tỉnh muộn lùi cả transaction; kill-switch hỏng thì session vẫn đóng mà traffic giữ nguyên. Quyền hẹp thứ tư (`flag_env_configs.updated_at`) có ca dương và ca âm (`is_enabled`, `is_tracked` vẫn bị từ chối) |
| **I31** | **Ma trận khôi phục của Cloud Adapter đúng ở cả mười điểm crash** [v4 — bằng chứng của C3] | Chạy tự động toàn bộ lưới K1 tới K10 của §4.5 trên emulator AWS độc lập (Moto): với mỗi step và mỗi điểm kill, giết tiến trình worker, khởi động lại, rồi khẳng định ba điều — (a) `listTaggedResources()` trả về **đúng số tài nguyên mong đợi**, không nhiều hơn, tức là không tạo trùng; (b) trạng thái trong sổ hội tụ về `READY` hoặc `DELETED`, không kẹt ở `CREATING`; (c) không có tài nguyên nào mang tag `udp.project` mà **không** có hàng tương ứng trong sổ. Hai ô bắt buộc phải xanh: **K3** (crash sau khi API trả về, trước khi ghi `provider_id`) và **K10** (mất sạch sổ, phải hội tụ được qua `rebuildLedgerFromCloud()`) — đó là hai chỗ state file thua |
| **I32** | **Drift được phát hiện, và không bao giờ bị tự sửa** [v4 — bằng chứng của C3] | (a) Deploy một domain rồi `kubectl edit` sửa replica của Deployment do Helm tạo; khẳng định `detectDrift()` trả `drifted = true` kèm diff đúng chỗ đã sửa. (b) Deploy xong chạy `detectDrift()` ngay, khẳng định trả `false` — trôi giả ngay sau khi cài nghĩa là hàm chuẩn hóa sai, và người dùng sẽ học cách bỏ qua cảnh báo. (c) **Chiều quan trọng nhất:** để drift tồn tại qua ba chu kỳ quét, khẳng định hệ thống **không** tự ghi đè và không có lời gọi ghi nào lên cluster; chỉ có `DomainConfig.last_error` được cập nhật |
| **I33** | **SDK không bao giờ ném lỗi ra ứng dụng của khách** [v4 — §6.8] | Property-based: bơm cache hỏng, flag thiếu variant, JSON sai kiểu, context rỗng, provider chưa `READY`; khẳng định **mọi** lời gọi trả `ResolutionDetails` hợp lệ với `errorCode` phù hợp và **không ngoại lệ nào thoát ra**. Đây là phần duy nhất của UDP chạy trong tiến trình của người khác, nên một lỗi ở đây làm sập ứng dụng của khách chứ không phải control plane **[v4.6]** Phần LÕI đã có (fuzz snapshot và context bất kỳ qua `prepareSnapshot`/`evaluate`/`evaluateAll`); phần provider (cache hỏng, chưa `READY`) ở #21 **[v4.7]** Phần provider: fuzz body `/sdk/config` và event stream bất kỳ cùng context bất kỳ qua SDK thật — mọi getter trả đúng kiểu, không ngoại lệ; hook và middleware bọc try/catch |
| **I34** | **Fail-static giữ đúng giá trị cuối và hội tụ sau khi hồi phục** [v4 — §6.8] | Ngắt mạng 5 phút giữa lúc có traffic; khẳng định mọi lời gọi vẫn trả đúng giá trị của snapshot cuối, `flagMetadata.stale = true`, và sau khi nối lại thì hội tụ về cấu hình mới trong một chu kỳ. Trạng thái xấu nhất phải là **cũ**, không bao giờ là **sai** hay **sập** **[v4.7]** Hiện thực: đơn vị (mất stream ⇒ polling, quá hạn ⇒ STALE đúng một lần, `trackedFlags` giữ nguyên, tươi lại ⇒ READY; 401 ⇒ ERROR rồi READY) và tích hợp (dừng Service 2 thật ⇒ STALE, giá trị cuối kèm `stale`; khởi động lại cùng cổng ⇒ READY). Ngắt 5 phút giữa lúc có traffic đo ở #22 **[v4.8] Đo 5 phút giữa lúc có traffic** (`pnpm --filter @udp/experiments i34`, `raw/I34-20260922-1916.json`, 20 lần đánh giá/giây): hố đen (proxy giữ kết nối, nuốt byte): 4 865 lần đánh giá, 0 sai/lỗi, STALE sau 110,8 s, hội tụ về thay đổi đã lỡ sau 8,1 s (ngưỡng 80 s) — ĐẠT; Service 2 chết: 4 836 lần đánh giá, 0 sai/lỗi, STALE sau 110,8 s, hội tụ về thay đổi đã lỡ sau 2,9 s (ngưỡng 80 s) — ĐẠT. STALE hợp lệ trong [100, 122] s kể từ lúc ngắt — đồng hồ "còn tươi" được làm mới mỗi nhịp tim nên lúc ngắt đã già tới một nhịp. Mất mạng trong cluster thật đã đo (03/12/2026, `raw/cluster-m3-20261203-1327.json`): NetworkPolicy chặn egress 300 s — 5 990 lần đánh giá, 0 sai/lỗi, STALE 114,8 s, hội tụ 3,1 s; Service 2 chết 300 s — 6 100 lần đánh giá, 0 sai/lỗi, STALE 119,2 s, hội tụ 9,8 s; `pass = true` cả hai pha |
| **I35** | **Oracle của E8 không thể nhìn thấy validator** [v4] | **[v4.10]** Một phép kiểm của `design-lint` đọc mã nguồn (`oracle-independence.test.ts`) khẳng định không file nào dưới `tests/oracle/` import bất cứ thứ gì dưới `modules/capability/` — hai lần sửa so với bản v4: cơ chế là một test trong bộ đã có chứ không phải `dependency-cruiser` (gói đó không có trong kho, và thêm một công cụ CI mới chỉ để canh một luật là một cái giá không cần trả), và đường dẫn là `modules/capability/` theo cây thật. Vi phạm là **fail build**. Kèm hai kiểm tra bổ trợ: (a) `git log` xác nhận commit của oracle **đứng trước** commit của validator; (b) trên không gian test, oracle sinh ra **đủ cả 7 mã lỗi** của §5.3 — mã nào không bao giờ xuất hiện thì hoặc oracle sai, hoặc mã đó là code chết |
| **I36** | **Không mã lỗi nào tồn tại ngoài catalog** [v4] | `ProblemDetails.code` khai kiểu là `keyof typeof ERROR_CATALOG`, nên một mã gõ sai hoặc bịa ra **không biên dịch được**. Đây là cưỡng chế bằng type system chứ không phải bằng test, nên không có đường lách. Kèm một test quét mọi lời gọi `throw` trong backend để bắt trường hợp mã được dựng động từ chuỗi |
| **I37** | **Mọi mã lỗi đều có thông điệp tiếng Việt** [v4] | Test duyệt toàn bộ `ERROR_CATALOG`, khẳng định mỗi mã có một khóa i18n tương ứng ở frontend và khóa đó không rỗng. Thêm mã mới mà quên dịch là **fail build**, thay vì hiện chuỗi mã trần cho người dùng cuối. Kiểm thêm chiều ngược: khóa i18n thừa (mã đã bị xóa) cũng fail, để catalog không phình theo thời gian |
| **I38** | **Query key của dữ liệu theo environment luôn chứa `envId`** [v4] | Test duyệt mọi hook trong `api/`, đối chiếu với danh sách hook env-scoped khai **tường minh**; hook nào trong danh sách mà query key thiếu `envId` là fail. Bug mà bất biến này chặn: cấu hình flag của `dev` bị cache lẫn sang `prod` — §10.12 gọi đúng tên nó là "loại lỗi rất khó phát hiện bằng mắt". Ngoại lệ (Flag Env Matrix, **[v4.9]** `segments` và `segment` — segment thuộc project chứ không thuộc environment) phải khai vào danh sách miễn trừ, giống cách I10 miễn trừ route |
| **I39** | **ORPHAN_RULE được cưỡng chế ở tầng database, cả hai chiều** [v4 — §6.7] | SQL chạy thẳng, không qua ORM — vì đường ghi của Service 3 (§1.2) không đi qua Zod nên trigger là hàng rào duy nhất. (a) Lưu rule có `serve` trỏ variant của flag khác — bị chặn. (b) Xóa variant còn được `serve` tham chiếu — bị chặn lúc COMMIT. (c) Đặt `default_variant_id` của flag A bằng variant của flag B — bị chặn; FK chỉ cưỡng chế *tồn tại*, không cưỡng chế *quyền sở hữu*. (d) `serve` sai hình dạng — `kind` lạ, JSON null, thiếu `weights`, `variantId` rỗng hoặc không phải uuid — **đều phải bị chặn**: trả mảng rỗng cho hình dạng không hiểu là im lặng cho qua. (e) Xóa cả FeatureFlag vẫn phải CHẠY TRÓT — constraint trigger hoãn tới COMMIT chính là để không chặn nhầm ca này. Chiều lưu ra `UDP01` → 422 `ORPHAN_RULE`; chiều xoá ra `UDP02` → 409 `VARIANT_IN_USE`. **Hai mã phải KHÁC nhau** — dùng chung một mã là mất `retryable`, và test phải khẳng định đúng mã chứ không chỉ khẳng định "có lỗi". **[v4.3]** (f) `serve.weights` phải tăng dần nghiêm ngặt theo `variantId` (`UDP04`, lỗi của writer ⇒ 500, không vào `ERROR_CATALOG` — cùng tiền lệ `UDP03`); serve vừa trỏ variant lạ vừa sai thứ tự báo `UDP01`; hàng cũ chưa sắp vẫn sửa được cột khác |
| **I40** | **Audit ghi cùng transaction với thay đổi nó mô tả** [v4.5 — §8.4] | (a) Một bước SAU hàng audit hỏng (tính `config_hash`) ⇒ hàng audit biến mất cùng thay đổi, `config_version` đứng yên — phép thử duy nhất phân biệt "cùng transaction" với "ghi riêng", vì mọi lỗi nghiệp vụ (409, 422) ném TRƯỚC hàng audit. Qua HTTP, dưới role `udp_s2` thật: (b) mỗi lời gọi ghi flag để lại đúng MỘT hàng mang người làm, IP, UA của người dùng — kể cả khi Portal tự gửi header nội bộ, S1 bỏ qua chúng; (c) thay đổi bị từ chối (409, 428, 403) không để lại hàng nào; (d) IP sai dạng — kể cả IPv6 kèm zone mà `INET` không nhận — bị bỏ chứ không làm lùi thay đổi; (e) thiếu người làm ⇒ 400, không ghi ẩn danh; (f) `before`/`after` của `flag.rule.update` không có `bucket_salt`. Bug mà bất biến chặn: dual-write — S1 ghi audit sau khi S2 commit thì mất dấu khi S1 hỏng giữa chừng, ghi trước thì audit kể về một thay đổi không xảy ra. **[v4.9]** Cùng phép thử áp cho `segment.create`/`update`/`delete`, `sdkkey.create`/`sdkkey.revoke` và `flag.activate`/`flag.archive`/`flag.restore` **[v4.11, Plan #44]** và `flag.variants.update` (`flag-variants.integration.test.ts`: một hàng mang người làm; mọi ca từ chối không để hàng nào) |
| **I41** | **Một token OIDC của một lượt chạy CI không bao giờ dùng được lần thứ hai, và điều đó do database cưỡng chế** [v4.12, Plan #61 61d-2a — §8.3, AC-11] | Cùng họ I22 và I39: cưỡng chế ở tầng database chứ không ở code review, vì nếu vỡ thì hệ thống sai một cách ÂM THẦM — một lượt replay được nhận thì deploy vẫn xanh và không ai thấy gì. (a) Gửi lại cùng một token với thân ĐỔI (ví dụ đổi `environment` sang production) ⇒ từ chối, KHÔNG có `DeploymentEvent` mới, và một hàng `AuditLog` `cicd.webhook.rejected` được ghi — qua HTTP thật, dưới role `udp_s1` thật, không mock. (b) Gửi lại cùng token với thân GIỐNG HỆT từng byte ⇒ coi là retry của CI: trả lại đúng kết quả cũ, vẫn đúng MỘT `DeploymentEvent` và đúng MỘT hàng `WebhookTokenUse` — phép thử phân biệt "một lần ghi" với "idempotency key", và là thứ chặn việc một lượt retry hợp lệ làm build đỏ trong khi deploy đã chạy thật. (c) Token ký hoàn hảo bằng khoá của một issuer KHÔNG thuộc cấu hình project ⇒ từ chối **và không một lời gọi mạng nào phát ra** (issuer mong đợi tính từ `tool_config` TRƯỚC mọi I/O; lấy discovery theo `iss` chưa xác minh là một bypass toàn phần cộng một primitive SSRF). (d) Lấy JWKS đi qua `createEgressFetch`: issuer trỏ vào một địa chỉ nội bộ ⇒ chặn ở tầng egress, không phải timeout. Bug mà bất biến chặn: secret HMAC lộ (đã nêu ở T6) thì kẻ bắt được một lời báo cũ sẽ phát lại được nó, và không phép kiểm nào trong mã chặn nổi nếu "một lần" không phải một ràng buộc của database |
| **I42** | **Khoá kiểm token của một CI chạy trong cụm luôn lấy từ CHÍNH cụm của project đang nhận webhook, không bao giờ từ một địa chỉ ngoài** [v4.12, Plan #61 61d-2b-1 — §8.3, §12.2, AC-11] | Cùng họ I41: vỡ thì hệ thống sai ÂM THẦM — một pod build trong cụm của project X deploy được vào project Y mà lượt deploy vẫn xanh. Bốn nửa, mỗi nửa một ô test: (a) token ký bằng khoá của một cụm KHÁC ⇒ từ chối, và phép khẳng định cho thấy UDP chỉ hỏi khoá của cụm của đúng project đó; (b) `sub` là một ServiceAccount khác trong CÙNG cụm ⇒ từ chối `TOKEN_CLAIM_MISMATCH` — chặn leo thang nội cụm, kể cả từ chính ứng dụng đang được deploy; (c) khoá lấy tại `/openid/v1/jwks` TRÊN kết nối API server đã xác thực, không bao giờ theo `jwks_uri` của discovery — transport giả khẳng định đúng hai URL và không một lời gọi nào rời tiến trình; (d) `id_token_signing_alg_values_supported` của cụm giao rỗng với allowlist ⇒ **503**, KHÔNG rơi về HMAC |

### 13.4 Kiểm thử bơm lỗi (fault injection)

Auto-rollback chỉ đáng tin nếu đã được chứng kiến hoạt động dưới lỗi thật. Bộ kịch bản dùng chung cho cả demo và cho phép đo §14:

| Kịch bản | Cách bơm | Kết quả kỳ vọng |
| -------- | -------- | --------------- |
| Lỗi 5xx tăng vọt ở nhánh mới | `POST /chaos/error-rate?p=0.3&scope=flag-on` — lỗi chỉ ở nhánh `on` của `POST /api/checkout` [v4.8] | ROLLBACK sau `maxConsecutiveBreaches` chu kỳ; đo được MTTD và MTTR |
| Latency tăng dần | `POST /chaos/latency?ms=800&rampSeconds=60&scope=flag-on` — tăng tuyến tính tới `ms` [v4.8] | ROLLBACK theo ngưỡng p99 |
| [v4.8] Lỗi chỉ ở một phần pod | Hai instance (3010, 3011) cùng job, tải chia đều; chaos ở MỘT instance | ROLLBACK; tín hiệu loãng một nửa nhưng vẫn vượt ngưỡng |
| [v4.8] Đối chứng âm: lỗi ở code dùng chung | `POST /chaos/error-rate?p=0.3&scope=shared` | Flag-level VẪN rollback (ngưỡng tuyệt đối) nhưng tỉ lệ lỗi người dùng KHÔNG giảm — giới hạn của C1 |
| Spike thoáng qua 10 giây | Bật lỗi rồi tắt ngay | **KHÔNG** rollback — chứng minh cơ chế `maxConsecutiveBreaches` |
| Prometheus chết giữa rollout | Scale Prometheus về 0 replica | HOLD, rồi FAILED với `EXPIRED` — không bao giờ tự promote |
| Traffic quá thấp | Ngừng bơm tải | Giữ HOLD, hiển thị `34/100 request`, kết thúc bằng `EXPIRED` |
| Worker chết khi đang provision | `kill -9` container ở state `CLUSTER` | Lease hết hạn, pg-boss giao lại job; worker mới đọc `ProvisionedResource` và `lookup()` theo tag nên **không tạo trùng** tài nguyên. Không có reaper tự viết nào tham gia (ADR-02 đk 2) |
| Worker bị treo rồi tỉnh dậy sau khi mất lease | `SIGSTOP` worker A quá thời hạn lease, để worker B nhận việc, rồi `SIGCONT` A | A bị chặn ở `fence.assert()` **trước** khi chạm cluster; nếu lọt tới lời gọi mạng thì Service 2 trả 412 vì `If-Match` mang version cũ (I17, I23). Khẳng định cluster chỉ nhận đúng một lệnh promote |
| Đổi nguồn metrics giữa lúc có rollout | Swap Prometheus sang VictoriaMetrics khi có session `IN_PROGRESS` | Bị chặn bằng 409 (§8.6). Nếu bỏ chặn để thử: khẳng định consumer được rebind trước khi provider cũ bị teardown, không có cửa sổ nào `hasData = false` do endpoint chết |
| Adapter cố gọi ra địa chỉ nội bộ | `tool_config` trỏ `http://169.254.169.254/` | Egress guard chặn, adapter nhận lỗi rõ ràng, không có request nào rời tiến trình (T11) |
| Mất kết nối SSE 2 phút | Chặn network của SDK | SDK reconnect, nhận full snapshot, cache đúng với server |
| Hai người sửa cùng một flag | Hai request đồng thời | Một request 409, không mất dữ liệu |

> **[v4.8] Hợp đồng chaos của sample-app** (chỉ khi `CHAOS_ENABLED=true`, ngược lại 404): `POST /chaos/error-rate?p&scope=flag-on|shared`, `POST /chaos/latency?ms&rampSeconds&scope`, `POST /chaos/reset`, `POST /chaos/session` (phiên đo mới — xoá dòng thời gian và blast radius), `GET /chaos/timeline` (mốc `fault-on`, `fault-off`, `cohort`, `config-changed{onShare, direction, cohortRemaining}`, `cohort-cleared{blast}`; bộ đếm blast radius). Lỗi chỉ áp ở `POST /api/checkout`. Tải cố định VÒNG MỞ: `pnpm --filter @udp/sample-app load` (thay k6 — không cài trên máy đo).

### 13.5 CI Pipeline của chính UDP

```
PR → lint + typecheck + unit + integration (Testcontainers)
   → build image
   → dựng kind cluster, chạy adapter contract test cho adapter bị ảnh hưởng
   → E2E rút gọn (1 cloud giả lập qua emulator AWS Moto)

Hằng đêm → toàn bộ adapter contract test
        → E2E đầy đủ
        → benchmark, đẩy số liệu vào bảng theo dõi của §14

Trước bảo vệ → chạy trên cloud thật, 3 nhà cung cấp, ghi lại toàn bộ số đo
```

> **Trạng thái hiện tại, và một sai lệch có chủ đích so với sơ đồ trên.** Đã dựng: `lint` (ESLint + typescript-eslint với luật type-aware), `typecheck`, `format:check`, và **toàn bộ bộ test của mọi package chạy mỗi push và mỗi PR trên một database dùng-một-lần** — `pnpm test:scratch`, đúng lệnh CI chạy; dựng lại toàn bộ chuỗi migration từ database trống là bước đầu của lượt đó (`pnpm db:verify-chain` vẫn là lượt nhanh cục bộ cho người sửa migration, ~2 phút, không cần mật khẩu role). Lượt CI cần năm chuỗi thật của ba role (`DATABASE_URL_S1`, `DATABASE_URL_S2`, `DATABASE_URL_S2_DIRECT`, `DATABASE_URL_S3` **[v4.2]**, và chuỗi session `DATABASE_URL_S3_DIRECT` cho kênh `LISTEN rollout_intent` **[v4.3]**) vì test của ba service nối bằng role của chính mình theo §1.2 và chốt `current_user` lúc boot; điều này đồng thời đóng một sai lệch cũ — job trước gán chuỗi owner cho `DATABASE_URL_S1/S2`, trái câu "không đưa owner vào runtime của service" của ADR-05. Database ấy nằm trên một **project Supabase riêng cho CI** (dựng một lần bằng `pnpm db:ci-bootstrap`), đặt cùng vùng với runner GitHub: mật khẩu của môi trường dev không rời máy dev, hai ngân sách 60 kết nối tách nhau, và round trip từ runner tới database ngắn hơn hẳn (đo 12/09/2026: 71ms từ runner Azure của GitHub tới `us-east-1`, so với 41–56ms từ máy dev tới Singapore và ~220ms nếu runner phải nói chuyện với Singapore), đủ gần hình học của triển khai thật để các khẳng định "trong vòng 1 giây" của I19 (đường ghi giữ row-lock vài round trip, NOTIFY, nạp snapshot một câu lệnh, SSE — xem §6.3 [v4.2]) chạy thật trên CI — lượt đầu: 3 test của tầng 3 xanh trong 18 giây. Số đo lượt đầu: 591 test, `@udp/db` 41s (108s khi CI còn chạy trên Singapore), `core-backend` 64s, `flag-service` 220s, cả job 5 phút 20 giây. Lượt `schedule` hằng đêm mới chỉ chạy lại bộ test này, và giữ project free của CI không bị tạm dừng sau một tuần không hoạt động. Chưa dựng: build image, `kind` + adapter contract test, E2E rút gọn; cả ba đều đợi Cloud Adapter và Domain Adapter ra đời, vì trước đó chúng không có gì để kiểm.

> Sai lệch: bảng §13.1 và dòng đầu của sơ đồ trên ghi **Testcontainers**, nhưng cả lượt dựng lại chuỗi migration lẫn bộ test đầy đủ đều dùng một **database dùng-một-lần tạo ngay trên chính instance PostgreSQL đang dùng** (`CREATE DATABASE` → `migrate deploy` → seed → test → `DROP DATABASE ... WITH (FORCE)`). Ba lý do, hai trong số đó là thứ Testcontainers không làm được: (1) nó chạy được ở nơi **không có Docker**; (2) nó kiểm trên **đúng phiên bản và đúng nền tảng đang dùng** (PostgreSQL 17.6 sau Supavisor) thay vì một container xấp xỉ; (3) các role riêng của nhà cung cấp (`anon`, `authenticated`, `service_role`) **có tồn tại** ở đó, nên khẳng định "không role NÀO KHÁC được cấp quyền trên schema public" của **I22** vẫn kiểm thật — trên một container sạch, ba role đó không tồn tại và khẳng định ấy xanh vĩnh viễn mà chẳng kiểm gì. Đổi lại, lượt kiểm cần quyền `CREATEDB`.

> Một điều cả hai lượt cố tình **không** làm: chạy `db:service-login`. Role trong PostgreSQL là đối tượng cấp **cluster**, không phải cấp database — đã đo: từ một database vừa tạo, cả ba role `udp_s*` đều nhìn thấy được, `SET ROLE` chạy bình thường, và chuỗi kết nối của `udp_s1`/`udp_s2` nối thẳng vào database ấy qua cả hai pooler (6543 và 5432, kênh LISTEN nhận notification). Cấp lại LOGIN trong lượt kiểm vì thế sẽ xoay mật khẩu của chính role mà môi trường thật đang dùng. Lượt `db:verify-chain` không cần mật khẩu role nào: seed và test của `@udp/db`, `@udp/design-lint` nối bằng `DATABASE_URL_DIRECT` rồi dùng `SET LOCAL ROLE` để kiểm GRANT. Lượt đầy đủ `test:scratch` thì cần chuỗi thật của cả ba role (năm chuỗi [v4.3], `pnpm db:ci-bootstrap` cấp cả ba), và trước khi chạy bước nào nó khẳng định **mọi** chuỗi kết nối trong env con trả về đúng `current_database()` và `current_user`: §1.2 chốt role lúc boot, còn chốt database là việc của lượt kiểm, vì thứ duy nhất đứng giữa bộ test và dữ liệu thật là phép đổi tên database trong chuỗi kết nối. Ba giới hạn đã đo của database dùng-một-lần, ghi ra để không ai tin nó mạnh hơn thực tế: (1) nó kế thừa role của cluster nhưng **không** kế thừa `ALTER DEFAULT PRIVILEGES` của database `postgres`. Điều này có hệ quả thật, đã đo trên hai project: `postgres` của project dev không có default privilege nào cho schema `public`, còn `postgres` của một project Supabase **mới** (`udp-ci`) mặc định cấp toàn quyền trên mọi bảng, sequence và hàm mới trong `public` cho `anon`, `authenticated`, `service_role` — database dùng-một-lần tạo từ `template1` thì không mang dòng nào trong số đó. Vì vậy I22 xanh trên CI là bằng chứng về **migration** (không GRANT thừa), không phải về môi trường; chạy migration của UDP thẳng lên `postgres` của một project mới sẽ làm mọi bảng UDP mở cho ba role nền tảng và I22 đỏ ở đó. **[v4.2]** Migration `public_schema_hardening` vì thế thu hồi default privilege của owner và quyền hiện có trên mọi bảng/sequence/hàm trong `public` khỏi ba role nền tảng, thu hồi USAGE trên schema khỏi ba role đó và khỏi PUBLIC, có điều kiện role tồn tại, rồi tự đọc lại ACL và gãy nếu còn — chạy ở mọi database được `migrate deploy` (database `postgres` của project CI không được migrate và không chạy test, nên giữ nguyên); I22 kiểm cả `pg_default_acl` lẫn ACL schema; (2) ACL của schema `public` khác nhau: ở `postgres` nền tảng đã thu hồi PUBLIC (`{postgres=UC, udp_s1..3=U}`), còn database mới mang mặc định PostgreSQL 15+ (`{pg_database_owner=UC, =U}`, PUBLIC có USAGE) — sau migration `public_schema_hardening` hai bên như nhau (PUBLIC không còn USAGE, chỉ owner và `udp_s1..3`), và I22 kiểm điều đó trực tiếp; (3) khi job CI bị huỷ giữa chừng, tiến trình bị giết trước khi kịp `DROP`, nên job có một bước `always()` xoá đúng database theo tên tất định `udp_scratch_ci_<run_id>_<run_attempt>`, và các chuỗi kết nối dẫn xuất (đã đổi tên database, GitHub không tự che) được che tường minh bằng `::add-mask::` trước bước đầu tiên.

> **[v4.11, Plan #50, D-P38] Build image, `kind` và E2E rút gọn đã dựng — câu "chưa dựng" ở trên là trạng thái trước Plan #50.** Job `kind` (push, PR, đêm, chạy tay) chạy ĐÚNG `pnpm deploy:up` của developer: build 6 image trong runner, `kind load` (không registry), Secret sinh cho lượt đó, migrate + seed, chờ sẵn sàng; rồi `pnpm --filter @udp/deploy e2e` — Portal phục vụ SPA qua nginx, đăng nhập QUA proxy `/api` (cookie + CSRF), tạo khoá CLIENT bằng API thật, SERVER key đọc `/sdk/config`, khoá CLIENT đánh giá OFREP, bật/tắt flag ở Portal ⇒ stream SSE của SDK nhận event mới và `/sdk/config` phản ánh nó (Luồng 4 trên NOTIFY thật), Prometheus trong cụm scrape sample-app với nhãn `namespace` của env dev seed. Làn đêm và chạy tay thêm **E9** (§14.1) và đẩy kết quả thành artifact. Mọi lệnh kubectl của `deploy/` và E9 ghim context `kind-udp` — context hiện tại của máy có thể là một cụm cloud thật. Khi đỏ, job in trạng thái cụm (`pnpm --filter @udp/deploy diagnose`). Job `i28` là cổng của §13.3. **Không dựng**, có mục sẵn trong sổ nợ: adapter contract test trên cluster thật (`I32-cluster`); lưới khôi phục trên emulator AWS (`I31-localstack`) đã dựng và đạt 04/12/2026 (job `grid-moto`, 50/51 ô xanh trên Moto); lượt "trước bảo vệ trên cloud thật" trái yêu cầu chi phí 0 (D-P37, E2). Chi phí 0 do cấu trúc: runner GitHub (hạn mức miễn phí; hạn chi tiêu mặc định $0 làm job dừng chứ không tính tiền), không đẩy image, không cloud.

> **[v4.11, Plan #52, D-P41] Job `vm` và workflow `Deploy`.** Job `vm` (push, PR, đêm, chạy tay) diễn tập máy công khai của §15.1 trên runner: chạy ĐÚNG `deploy/vm/bootstrap.sh` (k3s, cert-manager, Docker, Node — ghim trong `deploy/vm/versions.env`) build image + đẩy GHCR (`deploy/src/build-images.ts`) và ĐÚNG `deploy/vm/release.sh` (kéo image theo digest vào k3s — lượt PR từ fork không có quyền đẩy package nên đi đường dự phòng build tại chỗ với tag của commit — bản phát hành sinh từ `~/udp/vm.env`, migrate), rồi E2E qua HTTPS (`pnpm --filter @udp/deploy e2e:vm`) với chứng chỉ do cert-manager cấp từ CA tự ký: chuyển hướng HTTP, chứng chỉ đúng host, cookie `Secure` + CSRF qua hai lớp proxy, route theo tiền tố, đường nội bộ không lộ, SSE sống quá 60 giây qua Traefik, sao lưu hai dạng đích (prefix và Azure SAS) → khôi phục khứ hồi; E2E còn khẳng định `imageID` của pod khớp digest trong tệp phát hành (đường fork: đúng tag build tại chỗ) — job xanh không được phép là fallback lặng lẽ. Workflow `Deploy` chạy sau khi CI xanh cho một lần push lên `main` (hay chạy tay): build image trên runner, đẩy GHCR, gửi mã nguồn của ĐÚNG commit bằng `git archive` qua SSH (host key ghim) kèm tệp digest rồi chạy `release.sh` trên máy; chỉ phát hành đỉnh hiện tại của `main`; thiếu secret của environment `vm` thì bỏ qua. Chạy trên máy Azure thật đã đo 07/12/2026 (ĐẠT; sổ nợ `vm-azure-real`, tệp thô `vm-azure-real-20261207-1902.json`): chứng chỉ Let's Encrypt production, digest khớp 5/5, sao lưu/khôi phục khứ hồi.

> **[v4.11, Plan #47] Job `python`** (không chạm database): `ruff check`, `ruff format --check`, `mypy --strict` và pytest của `sdks/python` trên Python 3.11 — bản sàn của `requires-python`, nên cú pháp hay thư viện chuẩn mới hơn là đỏ ở đây. Job `test` dựng thêm `sdks/python/.venv` để `python-parity.test.ts` (provider Python với Service 2 thật) chạy trong cùng lượt test đầy đủ.

> **[v4.12, Plan #62] Hai workflow phát hành SDK — `Publish SDK` và `Publish SDK (diễn tập)`.** `publish.yml` chạy **chỉ theo tag `sdk-v*`** (không push, không PR, **không `workflow_dispatch`**), sàn `permissions: contents: read` ở cấp workflow và mọi job khai quyền tường minh: `gate` (`actions: read` — nó khẳng định `ci.yml` đã xanh trên đúng commit được tag, so version của tag với **cả hai** manifest, rồi chạy ba cổng đọc tệp và `@udp/deploy`), `build-npm` và `build-pypi` (chỉ `contents: read`, dựng artifact và đưa qua `upload-artifact`), rồi `npm` và `pypi` — **đúng hai** job cầm `id-token: write`, mỗi cái một environment riêng (`release-npm`, `release-pypi`) làm chốt duyệt tay, và chúng chạy **tuần tự** (`pypi` chờ `npm`) vì npm có nhiều cửa từ chối phía client hơn. Build tách khỏi publish để quyền publish không sống cùng job đã chạy `pnpm install`. `publish-rehearsal.yml` là tệp RIÊNG cho lượt chạy tay, không `id-token`, không environment, dừng ở `--dry-run`: cả hai registry ràng trusted publisher vào **tên tệp workflow**, nên việc một lượt chạy tay không phát hành được là tính chất do registry bảo đảm. Cấu trúc của cả hai tệp — quyền, environment, thứ tự `needs`, `--provenance`, ghim npm tường minh, ghim action bên thứ ba theo SHA 40 ký tự, và **không nhắc `secrets.`** — được `deploy/tests/ci-workflow.test.ts` canh trên YAML đã parse; `actionlint` không thay được nó (một bản dựng thử đúng hình dạng "dispatch publish thật" cho actionlint exit 0).

> **[v4.12, Plan #63, D-P55] Lượt CI đầu tiên trên GitHub — bốn job đỏ, năm gốc lỗi cùng loại, và cổng cho từng loại.** Nhánh của Plan #16–#62 chạy trên runner lần đầu ở PR #1 (run `37154337078`) và đỏ ở `signing-e2e`, `test`, `kind`, `vm`; câu "toàn bộ bộ test chạy mỗi push và mỗi PR" ở trên đúng về cấu hình, chưa đúng về kết quả cho tới lượt đó. Gốc lỗi, mỗi cái đo lại trên máy trước khi sửa: (1) **mã công cụ mà CI chạy ngoài tiến trình service nạp cấu hình runtime của service** — entry chính của `@udp/config` parse env và ném lúc nạp, entry chính của `@udp/db` nạp client Prisma bị gitignore; quét mọi entry của job không có env ra **năm** cái (`signing-e2e.ts` đỏ hôm đó; `build-smoke.ts`, E2E của `vm`, `deploy/tests/vm.test.ts` và `references.test.ts` của cổng phát hành sẽ đỏ ở lượt đầu chúng chạy tới). Sửa bằng subpath thuần (`@udp/config/build-toolchain`, `/domains`, hai subpath mới `@udp/http/errors`, `@udp/http/flagger-gate`) — cùng lối thoát 61d-3c đã chọn cho `chart:check` — và cổng `design-lint/tests/ci-entry-purity.test.ts` đo đồ thị import bằng esbuild: danh sách entry gồm glob khai tay và mọi tệp mà workflow gọi thẳng, đỏ khi đồ thị chạm `config/src/env.ts`, `db/src/index.ts` hay `db/src/generated/`, và đỏ khi đồ thị có `import()` không literal (esbuild không đi theo cạnh đó mà không cảnh báo — đúng chỗ `domain-adapter.registry.ts` nạp adapter). (2) **Clone nông**: `actions/checkout` mặc định một commit, nên cổng thứ tự của `adapter-core` đỏ sai hướng và I35 xanh mà không so gì; job `test` nay `fetch-depth: 0`, hai phép kiểm đó tự đỏ trước khi clone nông. (3) **Bước `test:scratch` bị chặn ở 40 phút** trong khi bộ test cần ~64 phút (đo: 21,5 phút trước `core-backend` ở chính lượt đó; `core-backend` 2283 giây ở máy dev; tệp nặng nhất chậm hơn ở CI 1,10 lần); trần nay 90 phút kèm căn cứ ngay cạnh. (4) **`pnpm --filter @udp/deploy up` chạy `pnpm update`** — `up` là bí danh có sẵn và lệnh có sẵn thắng script cùng tên; bước `pnpm deploy:up` "xanh" sau 7,6 giây mà không cụm nào được dựng. Script nay là `kind-up`/`kind-down`; cổng `design-lint/tests/script-names.test.ts` dò mọi tên script bằng chính pnpm ghim, qua script đánh dấu (một phép dò trong thư mục rỗng sẽ rơi về `exec` và chạy chương trình cùng tên trên PATH). (5) **Biến "service link" của kubelet**: Service `core-backend` sinh `CORE_BACKEND_PORT=tcp://…` trong mọi pod cùng namespace, trùng khoá cổng của `@udp/config` — ba service crash ở job `vm`; xem ghi chú [Plan #63] ở §15.1. Thêm hai điều chỉnh do độ dài của bộ test: concurrency cấp workflow có `event_name` và chỉ huỷ lượt PR (trước đây lượt đêm huỷ lượt push-main đang chạy, khiến `Deploy` không chạy và một tag trượt cổng phát hành), và nhãn runner ghim `ubuntu-24.04` (`ubuntu-latest` chuyển sang Ubuntu 26 từ 19/10/2026; job `vm` diễn tập máy 24.04) — trừ `build-smoke`, `signing-e2e`, hai job diễn tập pipeline sinh cho khách nên chạy đúng nhãn của pipeline đó (`GITHUB_ACTIONS_RUNNER`). `deploy/tests/ci-workflow.test.ts` canh cả ba điều. Kết quả thật trên runner: sổ nợ `ci-github-green`.

> **[v4.12, Plan #64, D-P56] Lượt CI #46 — bốn lỗi, rồi hai lỗi chỉ lộ khi bốn lỗi kia đã sửa.** 64a-64d sửa `signing-e2e` (ref vừa tag vừa digest), `kind` và `vm` (postgres kèm cụm không có SSL — `UDP_DB_TLS_MODE`, T15), log khởi động gọi sai tên lỗi, và I34 flaky lúc Service 2 tắt êm. Commit đồng bộ catalog trong job migrate (`340b316`) làm `kind` xanh lần đầu, nhưng bỏ phần nạp catalog khỏi seed — mà `test:scratch` và `verify-chain` chỉ chạy migrate rồi seed, nên khoảng 40 test tích hợp chết ở khoá ngoại `domain_configs_domain_type_fkey`. Sửa ở seed (một chỗ cho mọi đường) với cổng `catalog-seeded.test.ts`, chỉ đỏ được trên database mới dựng. Job `vm` lần đầu chạy tới test sao lưu và đỏ ở đó: bồn nhận là HTTP server trong chính tiến trình vitest, còn `kubectl wait` đi qua `spawnSync` và đứng yên event loop 300 giây — curl của CronJob bắt đầu 11:28:55, thoát 56 lúc 11:33:53, đúng giây `wait` hết giờ và bồn đóng; tái hiện trên máy với 3 MiB: chờ đồng bộ nhận 0 byte, chờ bất đồng bộ nhận đủ. Bài học là một loại: **tiến trình còn phải phục vụ thứ gì thì không được chờ đồng bộ** — `runAsync` cho chỗ chờ đó, và cổng của nó đỏ sạch thay vì treo vì tiến trình con tự có hạn (timer của vitest đứng cùng event loop).

> **[v4.12, Plan #65, D-P57] NetworkPolicy của PostgreSQL được đo trên hai bộ cưỡng chế.** Job `kind` (kind v0.31, kindnet rơi gói) và job `vm` (k3s, kube-router REJECT) chạy cùng một phép thử `deploy/e2e/netpol-probe.ts`: pod tới ClusterIP của Service `postgres` theo thứ tự kẹp - dương (namespace `udp`, nhãn `udp-migrate`), âm nhãn lạ, âm namespace khác với nhãn được phép, dương lần hai - mỗi pod lặp `pg_isready` mười lần. Đi bằng IP vì tên ngắn ở namespace khác gặp NXDOMAIN và `pg_isready` thoát 2 y như khi bị chặn; kẹp vì mã 2 cũng ra khi postgres đang khởi động lại; lặp đối xứng vì bộ cưỡng chế cần một nhịp để thấy IP của pod mới - dương chịu được trễ đó, âm không được lọt lần nào. Cổng manifest đi trước cụm: danh sách client dựng từ chuỗi kết nối trong manifest, nên một workload nối database mà quên policy đỏ ngay ở máy.

> **[v4.12, Plan #66, D-P58] Cổng nội bộ được đo bằng chính bên gọi.** Phía dương đi bằng `kubectl exec` vào pod Service 3 THẬT chứ không bằng pod thử: hai nhãn được phép (`core-backend`, `pd-controller`) đều là nhãn mà một Service chọn, nên pod thử mang chúng sẽ thành endpoint nhận request thật. Cùng lúc đo chốt ứng dụng: `GET /internal/stale-flags` trả 401 (thiếu bí mật) ở cổng nội bộ và 404 ở cổng công khai. Phía âm bằng `wget` của busybox tới ClusterIP của `internal-flag-service` - script phân loại theo câu `wget` in ra vì nó thoát 1 cho cả HTTP 4xx lẫn bị chặn: 0 tới được, 2 không tới, 3 có trả lời nhưng sai. Đối chứng: cổng công khai tới được từ pod lạ ở namespace khác - luật 1 không bị quên. **[v4.12, Plan #67, D-P59]** Danh tính bên gọi đo ở cả kind và k3s (`deploy/e2e/internal-identity-probe.ts`), mỗi phép đòi MÃ chính xác: Service 3 đủ ba lớp nhận đúng mã của route (400, 404); thiếu token, thiếu bí mật, token của audience kia ⇒ 401; pod do người cài dựng mang nhãn `pd-controller`, SA `default`, đúng audience và bí mật ⇒ 401; một ServiceAccount có quyền trong namespace (giả danh bằng `--as`) bị policy `udp-internal-identity` từ chối khi tạo pod hay Deployment mang SA bên gọi, đổi image, `exec`, xin token, sửa ConfigMap, còn pod SA `default` thì được (đối chứng: lần từ chối là của policy, không của RBAC); pod `hostPath` bị Pod Security từ chối; `auth can-i create tokenreviews` chỉ có ở bên nhận.

> **[v4.12, Plan #68, D-P60] `test:real` — `ClusterAccess`, `TokenRequest` và RBAC ba SA trên API server thật.** Job `kind` sau `deploy:up` (cụm dựng với `UDP_KIND_AUDIT=1`, `deploy:up` kiểm fail-closed rằng audit thật sự bật) chạy `bash deploy/kind/test-real.sh`: xin token quản trị tạm (`kubectl create token`, `cluster-admin`, đã `::add-mask::`, chỉ sống trong bước đó, thu hồi ở `always()`), chạy `pnpm --filter @udp/core-backend test:real` (`vitest.real.config.ts`, bộ test riêng `tests/real/*.real.test.ts`, cấu hình thường loại trừ `tests/real/**` có cổng `vitest-include` canh), rồi grep đúng chuỗi token quản trị trong đầu ra test và audit log — thấy là đỏ. Máy dev chạy cùng bộ test trên envtest (`deploy/envtest/up.sh`, `kube-apiserver` + etcd của `setup-envtest`, `--authorization-mode=RBAC`, audit policy trong repo, ba biến ra một tệp quyền 0600). Đo được: bootstrap áp hai lần không đổi nội dung, `probe`/`read`/`delete`/`patch` 404, NetworkPolicy kẹp của namespace env (chỉ kind), `TokenRequest` ba SA (`exp - iat` = 3600, xin lại đúng mốc `expiresAt - skew`), RBAC §12.2 (SSAR mọi ô, SSRR không quyền thừa, 403 đúng dạng RBAC, audit mang đúng username). Chưa đo: `watch`/410, 429 `Retry-After`, `egressTransport` (chặn loopback), truy vấn thật qua `proxyService`, lượt deploy đầy đủ qua mã nghiệp vụ — xem sổ nợ `I32-cluster`, `clusteraccess-direct`, `I25-cluster` (giữ 53 mục). Riêng `I24-cluster` đã trả trọn 04/12/2026 bằng bộ `test:real-db` (API server envtest thật + database scratch, job `test`): `expiresAt` của route cấp token trên đường thật và token vắng mặt trong database/log Service 1 — xem mục I24 ở bảng bất biến và sổ nợ. Thiết kế sửa cho đúng mã: §12.2 và §4.6 ghi `services/proxy` "chỉ service nguồn metrics" trong khi bootstrap cấp cho mọi Service trong `udp-system` (D-P60).

---

## 14. Kế hoạch đánh giá thực nghiệm

> **[v4.11, Plan #56]** Trạng thái và biểu đồ của MỌI phép đo dưới đây xem được ở Bảng điều khiển nền tảng,
> trang **Bằng chứng** (`/admin/evidence`, §10.11): đọc thẳng từ tệp thô, kèm nguồn, tải CSV để vẽ lại.

Đề cương ghi *"tùy điều kiện"* cho phần đo DORA và khảo sát Developer Experience — nghĩa là có khả năng luận văn không có đánh giá định lượng nào, đây là điểm dễ bị chất vấn nhất khi bảo vệ. Mục này chia phép đo thành hai nhóm rõ ràng: nhóm **cam kết** (chỉ phụ thuộc vào chính hệ thống, chắc chắn làm được) và nhóm **tùy điều kiện** (cần người dùng thật).

### 14.1 Nhóm cam kết — không phụ thuộc người dùng bên ngoài

| # | Chỉ số | Phương pháp | Chứng minh luận điểm |
| - | ------ | ----------- | -------------------- |
| **E1** | **Effort mở rộng adapter** — LOC, số giờ, **số file phải sửa ngoài thư mục adapter**, số lần phải phá vỡ interface, số lần phải nới lỏng contract test | Ghi nhật ký khi thêm lần lượt: Cloud Adapter thứ 2 (GCP), thứ 3 (Azure), một Domain Adapter mới trong domain đã có, và một **domain mới hoàn toàn**. Bốn biện pháp kiểm soát threat-to-validity: (a) **đóng băng interface bằng git tag** trước khi viết adapter kế tiếp, mọi thay đổi sau đó đếm là một lần phá vỡ; (b) adapter thứ ba do **người ngoài nhóm** viết chỉ dựa trên tài liệu, không hỏi tác giả; (c) một `SaaSAdapter` **cố ý không vừa khung** (không deploy gì vào cluster), đếm số lần bộ contract test phải nới lỏng; (d) `git diff --stat` cho số khách quan | **C2** và **C3**. Chỉ số quyết định là *số file phải sửa ngoài adapter*: kỳ vọng **0** khi thêm tool — **được CI cưỡng chế** bằng I28 chứ không chỉ được đo một lần — và **1** khi thêm domain (khai trong `domains.ts`; **[v4.12, Plan #64]**, §5.3). **[v4.11, Plan #42] Kết quả** (`docs/measurements/README.md`, E1, đo từ git): 72/72 tool thêm SAU tag; **0** phá vỡ tên interface, **0** nới lỏng contract, **0** lần sửa danh mục domain; một mở rộng bối cảnh (`environments`, D-P29); một mở rộng KIỂU buộc sửa adapter đã có (D-P28: 6 adapter CI/CD). Mục (b) — adapter do người ngoài nhóm viết — cần người thật |
| **E2** | **Provisioning time** theo từng cloud | 3 lần lặp mỗi cloud, cùng cấu hình, báo cáo trung vị và khoảng biến thiên; tách riêng thời gian network / cluster / domain | So sánh ba Cloud Adapter; dữ liệu đầu vào cho phần tối ưu hóa của đề cương. **[v4.11, Plan #50]** Không đo: cần ba cloud thật, trái yêu cầu chi phí 0 (D-P37) — sổ nợ (E2) |
| **E3** | **Flag evaluation latency** — p50, p99, throughput | k6 trên SDK local evaluation, 1/10/100 flag, 1/10/50 rule/flag. So sánh với remote evaluation làm đối chứng | Khẳng định "< 1ms" bằng số, không bằng lời **[v4.6] Số nền của lõi** (`pnpm --filter @udp/flag-evaluator bench`): p50 1–2,6 µs, p99 ≤ 6 µs trên lưới 1/10/100 flag × 1/10/50 rule; E3 đầy đủ cần provider (#21) **[v4.8] Phương pháp sửa:** bỏ "k6 trên SDK local" — k6 đo HTTP, còn đánh giá local là lời gọi trong tiến trình; đo qua SDK OpenFeature THẬT (hook `ff` tự gắn, ≤ 3 flag tracked) trên provider THẬT nạp snapshot tổng hợp, lõi trần cùng lưới để tách chi phí SDK, rule cuối khớp, 3 vòng xáo thứ tự + ép GC, percentile nearest-rank trên mẫu gộp (`bench-evaluate.ts` cùng định nghĩa). **[v4.8] Đo qua provider + SDK thật** (`pnpm --filter @udp/experiments e3`, `raw/E3-20260922-1906.json`): p50 9,2–12,3 µs, p99 ≤ 24,9 µs trên cả lưới (lõi trần cùng lần đo: p50 0,9–3,9 µs) — dưới 1 ms hai bậc độ lớn; OFREP (đối chứng remote, khoá CLIENT, 8 req/s, context khác nhau, gồm tra khoá database) p50 57,6 ms, p99 108,1 ms dev-geometry. Máy đo chỉ trống 1 GiB RAM lúc đo — số µs chính thức từ máy yên nằm ở sổ nợ (E3-quiet) |
| **E4** | **Flag propagation delay** — từ lúc bấm trên Portal tới lúc SDK đổi giá trị | 100 lần đo cho **mỗi** giá trị của `CHANGEFEED_MODE` (`snapshot` và `delta`), mỗi chế độ chạy có và không có `NOTIFY`. Ghi thêm băng thông và số truy vấn database mỗi lần thay đổi | Giá trị của kiến trúc ba tầng; **xác lập ngưỡng** mà tầng delta bắt đầu đáng giá — biến một lựa chọn kiến trúc thành kết luận có số liệu **[v4.8] Phương pháp:** điểm đầu là lần ghi vào Service 2 (Portal chưa có; S1 chỉ thêm một bước HTTP nội bộ); trục kích thước env 1/10/100 flag × 4 ô × 100 lần; chờ U(0, 1 s) giữa hai lần (không lệch pha với chu kỳ poll); truy vấn/lần = delta `udp_flag_db_queries_total` trừ tốc độ nền đo trong ≥ 120 s rỗi; byte phía server và phía SDK. **[v4.8] Số dev-geometry** (máy dev → Supabase Singapore, `pnpm --filter @udp/experiments e4`, `raw/E4-20260922-1702.json`; điểm đầu là lần ghi vào Service 2; độ trễ gồm cả RTT của lần ghi): 1 flag: snapshot/NOTIFY p50 896 ms (348 B, 14,6 truy vấn); snapshot/poll p50 1 101,5 ms (350 B, 12,9 truy vấn); delta/NOTIFY p50 895,1 ms (361 B, 14,2 truy vấn); delta/poll p50 1 123 ms (361 B, 12,9 truy vấn) · 10 flag: snapshot/NOTIFY p50 1 098,8 ms (1 753 B, 14,6 truy vấn); snapshot/poll p50 1 181,3 ms (1 754 B, 12,8 truy vấn); delta/NOTIFY p50 908,1 ms (361 B, 14 truy vấn); delta/poll p50 1 101,9 ms (361 B, 12,9 truy vấn) · 100 flag: snapshot/NOTIFY p50 1 184,3 ms (15 884 B, 14,5 truy vấn); snapshot/poll p50 1 463,1 ms (15 884 B, 12,8 truy vấn); delta/NOTIFY p50 1 019,5 ms (361 B, 14,6 truy vấn); delta/poll p50 1 249,7 ms (361 B, 12,8 truy vấn). Lần hết giờ: 0. Hình học CI (cùng vùng với database) — sổ nợ (E4-ci) |
| **E5** | **MTTD và MTTR của auto-rollback** | Kịch bản bơm lỗi §13.4. Đo ba mốc: lỗi bắt đầu → hệ thống ra quyết định rollback → người dùng hết bị ảnh hưởng. **So sánh ba cách:** flag-level (C1), service-level udp-driven, service-level tool-driven (Flagger). **Thiết kế thí nghiệm, năm điểm:** (1) **Đăng ký giả thuyết trước khi chạy** — ghi kỳ vọng và điều gì sẽ bác bỏ nó vào repo, có commit hash, trước lần đo đầu tiên; (2) ≥ 10 lần lặp mỗi cách trên **cùng bộ tham số phân tích** (`scrape_interval`, `metric_window`, `analysis_interval`, `maxConsecutiveBreaches` giống hệt), tải k6 cố định, báo cáo **trung vị và khoảng tứ phân vị** chứ không phải trung bình vì phân bố bị chặn dưới nên lệch phải; (3) **phân rã MTTD** thành `scrape_lag + window_fill + analysis_tick + streak_confirm` và báo cáo từng thành phần; (4) **lưới ba loại lỗi** — 5xx tăng vọt, latency tăng dần, và lỗi cục bộ chỉ ở một phần pod; (5) **một đối chứng âm**: kịch bản mà flag-level *đáng lẽ không được giúp* (bug nằm ở code dùng chung cả hai nhánh) và khẳng định nó đúng là không giúp. Ngoài MTTD và MTTR, đo thêm **blast radius** = số request đã bị phục vụ nhánh lỗi (`MTTR × RPS`) | **C1** — phép đo quan trọng nhất của luận văn. **Kỳ vọng đăng ký trước:** MTTD **tương đương** giữa ba cách vì cùng nguồn tín hiệu và cùng tham số; khác biệt nằm ở **MTTR** và do đó ở blast radius. Phân rã ở điểm (3) chứng minh sự tương đương **bằng cấu trúc** rồi mới dùng số để xác nhận, thay vì hy vọng ba con số tình cờ bằng nhau. Nếu MTTD vẫn lệch đáng kể thì đó là dấu hiệu tham số chưa cân bằng, **không phải** ưu thế của C1, và phải điều tra rồi báo cáo thay vì trình bày như kết quả có lợi. Đối chứng âm ở điểm (5) là thứ thuyết phục hội đồng khó tính hơn mọi con số thắng: nó cho thấy nhóm đã chủ động đi tìm chỗ đóng góp của mình **không** có tác dụng **[v4.8] Đăng ký trước:** `docs/measurements/E5-preregistration.md` (harness từ chối chạy khi file chưa commit hoặc có sửa đổi, ghi hash vào kết quả). Phân rã theo mốc QUAN SÁT được: `scrape_lag` (có hiệu chỉnh lệch đồng hồ VM Prometheus) + `detect` (lấp cửa sổ + chờ tick — không tách được từ ngoài) + `streak_confirm`; ngữ nghĩa chuỗi của S3 (lần vượt được đếm cách nhau ≥ cửa sổ ⇒ `streak_confirm` ≈ 60 s) khác Flagger `threshold: 2` (≈ 30 s) — ghi là dự đoán cấu trúc, không phải thắng thua. T3 qua NHÓM DÒ user (nhóm con ở `on` lúc bơm lỗi rời `on`); blast radius = request PHỤC VỤ nhánh lỗi trong [T0, T3] (tỉ lệ `MTTD + MTTR`, thay `MTTR × RPS`); tải vòng mở 50 rps thay k6; đối chứng âm đo tỉ lệ lỗi 60 s trước/sau quyết định. Chạy thật cần Prometheus + ba service + hai sample-app: sổ nợ; hai nhánh service-level còn chặn bởi CODE (Service 3 chưa có executor SERVICE_LEVEL) |
| **E6** | **Tỉ lệ rollback nhầm** | Chạy kịch bản spike thoáng qua 20 lần với `maxConsecutiveBreaches` = 1 và = 2 | Chứng minh giá trị của cơ chế chống rollback nhầm |
| **E7** | **Chất lượng phân phối của consistent hashing** | 1 000 000 userId ngẫu nhiên, đo sai lệch so với % mong muốn; kiểm định chi-square | Tính đúng đắn của thuật toán chia nhóm **[v4.6] Đã đo** (qua `evaluate`): χ² = 2,16 / 1,50 / 2,97 cho 10/90, 1/99, 20/30/50 — dưới tới hạn α = 0,001. **[v4.11, Plan #56]** Harness chuyển sang `pnpm --filter @udp/experiments e7` và ghi tệp thô như mọi phép đo (`raw/E7-20260930-1118.json`: χ² = 0,125 / 0,340 / 2,301 với N = 1 000 000 — userId và salt ngẫu nhiên mỗi lượt nên χ² đổi theo lượt, vẫn dưới tới hạn 10,828 / 10,828 / 13,816) |
| **E8** | **Độ phủ của capability validator, đối chiếu với oracle độc lập** | Differential testing: sinh tập adapter ngẫu nhiên, chạy qua **validator** và qua **oracle**, khẳng định hai bên khớp mọi lần. Sau đó **mutation testing** lên validator; số mutant bị giết là chỉ số báo cáo. Độc lập của oracle được cưỡng chế bằng **năm quy tắc dưới bảng này**, không phải bằng lời hứa | **C2** — validator không bỏ sót tổ hợp sai. Chỉ số: số mutant sống sót (kỳ vọng 0), và số mã lỗi trong 7 mã của §5.3 được oracle sinh ra ít nhất một lần (kỳ vọng 7/7). **[v4.11, Plan #42] Kết quả** (E8): **17/17** mutant viết tay bị giết, oracle sinh **7/7** mã; differential riêng giết 14 — lần đo đầu (13) lộ ra bộ sinh không có `conflicts`, đã vá; 3 mutant còn lại là kiểm khai báo sai dạng, ngoài miền differential |
| **E9** | **Tài nguyên tiêu thụ của UDP** | CPU/RAM của 3 service khi rỗi và khi tải (100 rollout đồng thời, 1 000 SDK kết nối SSE) | Tính khả thi vận hành **[v4.11, Plan #50, D-P38] Harness:** `pnpm --filter @udp/experiments e9` đọc Summary API của kubelet (CPU = Δ`usageCoreNanoSeconds`/Δt, RAM = `workingSetBytes`) trên cụm kind của CI, làn đêm; hai pha: rỗi và 1 000 stream `/sdk/stream` thật bằng SERVER key seed; thiếu stream ⇒ không ghi số; suy ra RAM mỗi stream của Service 2. Kết quả là artifact của runner — chính thức khi commit vào `raw/`. Nhánh 100 rollout và hai pha ADR-05: sổ nợ (E9) |
| **E10** | **DORA metrics tính từ Event Store** | Tự động tính từ `DeploymentEvent` trên chính dữ liệu vận hành của UDP trong quá trình phát triển | Deployment Frequency, Lead Time, Change Failure Rate, MTTR — **có số kể cả khi không có người dùng ngoài** |
| **E15** | **Ma trận crash — đối chứng trực tiếp với Terraform và Pulumi** [NEW v4 — bằng chứng chính của **C3**] | Cùng một mục tiêu **13 tài nguyên** (VPC, 2 subnet, IGW, NAT, route table, SG, 2 IAM role, cluster, OIDC provider, nodegroup, addon), ba hiện thực: UDP adapter, Terraform, Pulumi. Với **mỗi bước** và **mỗi điểm kill** của lưới K1 tới K10 (§4.5), giết tiến trình rồi chạy lại, đo bốn chỉ số: (1) số tài nguyên **tạo trùng**; (2) tài nguyên **mồ côi** còn lại, quy ra **USD mỗi giờ** chứ không phải số lượng, vì NAT gateway và load balancer là tiền thật; (3) **có cần can thiệp thủ công không** — nhị phân, và đây là ô Terraform thua ở K3 vì phải `import` bằng tay; (4) thời gian hội tụ khi chạy lại. Phần lớn ô chạy trên **emulator AWS (Moto)** nên gần như miễn phí; các ô liên quan tới EKS chạy trên AWS thật, log thô lưu vào repo | **C3.** Đây là kiểm soát threat-to-validity **mạnh hơn hẳn** cách đo effort: nó đo **kết quả quan sát được** trên một lưới sự kiện xác định trước, không đo công sức của chính nhóm và không phụ thuộc thiện chí của ai. **Cam kết trung thực:** công bố **cả những ô UDP thua**. Nếu UDP không thắng ô nào thì đó vẫn là kết quả có giá trị và vẫn xuất bản, kèm kết luận nên chuyển sang engine có sẵn — ADR-07 đã để `ResourceStep` làm sẵn ranh giới thay engine |
| **E16** | **Ma trận drift — đối chứng với Helm và Argo CD** [NEW v4 — bằng chứng của **C3**, trục Domain Adapter] | Deploy cùng một bộ tooling (Prometheus, Istio, cert-manager) bằng ba cách: Domain Adapter của UDP, `helm install` trần, và Argo CD. Với mỗi cách, gây **năm loại sửa đổi ngoài luồng**: đổi replica, đổi image tag, xóa một ConfigMap, thêm nhãn lạ, và xóa hẳn một Deployment. Đo: (1) **có phát hiện được không**; (2) **độ trễ phát hiện**; (3) diff báo cáo có **chỉ đúng chỗ đã sửa** hay chỉ nói "đã trôi"; (4) hành vi mặc định là báo cáo hay tự ghi đè | **C3.** Argo CD tự sync theo mặc định, Helm chỉ biết khi có người chạy `diff`. UDP chọn **phát hiện nhưng không tự sửa** (§8.6); phép đo này biến lựa chọn đó thành một vị trí có số liệu thay vì một sở thích. Đồng thời kiểm chứng I32 |
| **E14** | **Chi phí cardinality của nhãn `ff`** — số series Prometheus tăng thêm, dung lượng TSDB, và độ trễ scrape khi số flag đang rollout tăng | Chạy ứng dụng mẫu với `T` = 0, 1, 2, 3 flag đang track, mỗi flag `V` = 2 và `V` = 4 variant, trên `R` = 10 route. Với mỗi tổ hợp: đếm series thực tế bằng `count({__name__="http_server_request_duration_seconds_bucket"})`, đo dung lượng TSDB sau 1 giờ, và đo thời gian scrape. **Đối chiếu với công thức dự đoán** `R × S × M × (B + 3) × (1 + T × V)` ở §6.6 [v4.8: công thức chính xác]; sai lệch giữa đo và dự đoán chính là kết quả cần báo cáo. Chạy thêm một mốc đối chứng `T = 50` (gắn nhãn cho *mọi* flag như v3 định làm) để cho thấy trần `trackedFlags ≤ 3` không phải con số tùy tiện | **C1** — đóng góp này đòi ứng dụng phát metric có nhãn theo nhánh flag, nên phải chứng minh cái giá của nó là **cộng thêm chứ không nhân chéo** và nằm trong mức chấp nhận được. Không có E14 thì phản biện "gắn nhãn theo flag sẽ nổ cardinality" không có câu trả lời bằng số **[v4.8] Đo phía ứng dụng** (`pnpm --filter @udp/experiments e14`, `raw/E14-20260922-1542.json`): công thức `R·S·M·(B+3)·(1+T·V)` khớp TUYỆT ĐỐI ở 10/10 ô khi mọi tổ hợp xuất hiện; với provider + hook thật và phân phối hash thật, số series quan sát đạt 0,972–1 trần. T = 3, V = 2: 1 820 series, exposition 325,4 KiB, dựng `/metrics` 1,97 ms; đối chứng T = 50: 26 260 series (V = 2) và 52 260 series, 9,2 MiB, 93,8 ms (V = 4). Dung lượng TSDB sau 1 giờ và scrape duration phía Prometheus: sổ nợ (E14-prometheus) |

#### Năm quy tắc cưỡng chế tính độc lập của oracle (E8) [NEW v4]

Một oracle viết bởi cùng người, sau khi đã viết validator, sẽ thừa hưởng đúng những hiểu nhầm của validator và **không kiểm được gì**. Nói "oracle độc lập" là chưa đủ; độc lập phải là thứ máy kiểm được:

| # | Quy tắc | Cưỡng chế bằng gì |
| - | ------- | ----------------- |
| 1 | Oracle là **brute-force duyệt toàn bộ tập con** của không gian adapter, quyết định hợp lệ hay không bằng cách áp thẳng bảng quy tắc ở §5.3. **Không** dựng đồ thị, **không** topological sort, **không** dùng chung một dòng code nào với validator | Review, cộng chính độ dài: oracle phải ngắn tới mức hiển nhiên đúng khi đọc |
| 2 | Oracle nằm ở `tests/oracle/` và **bị cấm import** bất cứ thứ gì dưới `modules/capability/` | **Bất biến I35**: **[v4.10]** một phép kiểm của `design-lint` đọc mã nguồn và fail build nếu vi phạm |
| 3 | Oracle được **commit trước** validator | `git log` là bằng chứng kiểm được, không phải lời kể trong luận văn |
| 4 | Oracle phải sinh ra **cả 7 mã lỗi** của §5.3 ít nhất một lần trên không gian test | Test riêng. Mã nào không bao giờ xuất hiện thì hoặc oracle sai, hoặc mã đó là code chết — cả hai đều cần biết |
| 5 | Sau khi hai bên khớp, chạy **mutation testing** lên validator. Mutant sống sót nghĩa là bộ sinh test còn yếu, không phải validator đúng | Số mutant bị giết là số liệu của E8 |

> **Quy tắc 1 kết hợp quy tắc 4 là phần mạnh nhất:** oracle được viết **từ bảng quy tắc trong tài liệu thiết kế**, không phải từ code. Nên nếu tài liệu và validator bất đồng thì test fail. Điều đó đóng vòng lặp giữa đặc tả và hiện thực — thứ mà một khẳng định "chúng tôi có test" thông thường không làm được.

> **Vì sao E14, E15, E16 nằm trong nhóm cam kết dù mang số lớn hơn E11–E13:** đánh số theo **thứ tự được bổ sung**, không theo nhóm. Cả ba đều thêm ở v4 và **không phụ thuộc người dùng bên ngoài** nên thuộc nhóm cam kết; E11–E13 có từ trước và cần người dùng thật. Giữ nguyên số thay vì đánh lại, vì §1.1, §4.5, §5.2 và §6.6 đã trích dẫn chúng đích danh. **Tổng: 13 phép đo cam kết, 3 phép đo tùy điều kiện.**
>
> **Bản đồ phép đo theo đóng góp:** C1 dựa vào **E5, E6, E14**; C2 dựa vào **E1, E8**; C3 dựa vào **E15, E16** và E1 ở vai trò bổ trợ. E2, E3, E4, E7, E9, E10 là số liệu nền cho toàn hệ thống. Mỗi đóng góp có ít nhất hai phép đo độc lập, nên hỏng một phép đo không làm sập một đóng góp.

> **E10 là mấu chốt để gỡ chữ "tùy điều kiện":** DORA metrics không nhất thiết phải đo trên người dùng thật. Chính quá trình nhóm dùng UDP để deploy ứng dụng mẫu đã sinh ra `DeploymentEvent` đủ để tính **cả năm** chỉ số (§8.3 giải thích từng cột cần cho chỉ số nào). Kết quả nên được trình bày như *"DORA metrics của luồng phát triển ứng dụng mẫu trên nền tảng"*, nêu rõ giới hạn về quy mô mẫu — trung thực và vẫn có số liệu.

### 14.2 Nhóm tùy điều kiện — cần người dùng thật

| # | Chỉ số | Phương pháp | Điều kiện |
| - | ------ | ----------- | --------- |
| **E11** | **Developer Experience** — thang đo SUS (System Usability Scale, 10 câu chuẩn hóa) | 10–15 sinh viên cùng khoa, mỗi người thực hiện cùng một bộ nhiệm vụ: import repo, cấu hình 3 domain, tạo flag, chạy rollout | Chỉ cần bạn bè dùng thử, không cần doanh nghiệp — khả thi cao |
| **E12** | **Time-on-task** | Bấm giờ từng nhiệm vụ, so sánh với thời gian tự dựng thủ công cùng stack | Cùng nhóm người dùng ở E11 |
| **E13** | **Tỉ lệ hoàn thành và số lỗi thao tác** | Quan sát trực tiếp, ghi lại điểm nghẽn | Cùng nhóm người dùng ở E11 |

> **SUS được chọn có chủ đích:** đây là thang đo đã chuẩn hóa, có điểm chuẩn tham chiếu công bố rộng rãi, cho ra **một con số 0–100 so sánh được** — thuyết phục hơn nhiều so với bảng khảo sát tự chế. Với n = 10–15, kết quả nên báo cáo kèm khoảng tin cậy và nêu rõ đây là mẫu thuận tiện, không đại diện cho quần thể developer nói chung.

### 14.3 Bảng so sánh với công trình liên quan

Ngoài số đo, luận văn cần một bảng đối chiếu tính năng để định vị đóng góp:

Bảng phải được đọc cùng nguyên tắc phát biểu ở §1.1: **không tuyên bố "đầu tiên"**. Vì vậy dòng cuối không hỏi "ai có auto-rollback ở mức flag" (nhiều nền tảng có) mà hỏi **những thuộc tính cụ thể tạo nên khoảng trống mà UDP lấp**.

**Nhóm (a) — IDP / platform orchestrator:**

| | Backstage | Port | Humanitec | Kratix | KubeVela / OAM | Otomi / Devtron | **UDP** |
| - | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Self-service portal | ✓ | ✓ | ✓ | — | — | ✓ | ✓ |
| Chọn tool theo từng domain | Qua plugin | Một phần | ✓ | ✓ | ✓ | Cố định | ✓ |
| Multi-cloud + BYOC | — | — | ✓ | ✓ | Một phần | Một phần | ✓ |
| Ràng buộc liên domain **khai báo được** | — | — | Suy từ resource graph | `requiredPromises` | `conflictsWith` cho trait | — | **✓ (C2)** |
| Cùng một đồ thị vừa chặn cấu hình sai, vừa sinh thứ tự deploy/teardown, vừa **rebind** consumer lúc chạy | — | — | Một phần | Một phần | — | — | **✓ (C2)** |
| Feature flag tích hợp trong portal | Plugin ngoài | Plugin ngoài | — | — | — | Một phần | ✓ |
| Progressive delivery mức service | Plugin ngoài | Plugin ngoài | — | — | Qua addon | ✓ | ✓ |

**Nhóm (b) — nền tảng feature flag có guarded rollout.** Đây là nhóm quyết định cách phát biểu C1, vì **tất cả đều đã đóng vòng lặp metric → rollback ở tầng flag**:

| | LaunchDarkly Guarded Rollouts | GrowthBook Safe Rollouts | Statsig Safeguards | Unleash Safeguards | Bucketeer | Harness FME | flagd + OFREP | Flagger / Argo Rollouts | **UDP** |
| - | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| Auto-rollback theo metric ở **mức flag** | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | ✓ |
| Auto-rollback theo metric ở **mức pod version** | — | — | — | — | — | — | — | ✓ | ✓ |
| **Cùng một control loop cho cả hai trục** | — | — | — | — | — | — | — | — | **✓ (C1)** |
| Tín hiệu lấy từ **observability sẵn có của hạ tầng** (Prometheus/OTel) thay vì event SDK gửi về vendor | — | Một phần (data warehouse) | — | — | — (goal event) | — | — | ✓ | **✓ (C1)** |
| Mã nguồn mở, self-hosted được | — | ✓ | — | Một phần | ✓ | — | ✓ | ✓ | ✓ |
| Nằm **trong** control plane của một IDP | — | — | — | — | — | — | — | — | **✓ (C1)** |

**Nhóm (c) — công cụ quản lý hạ tầng và tooling, cho C3.** Câu hỏi ở đây không phải "ai provision được cluster" (tất cả đều được) mà **trạng thái sống ở đâu và chuyện gì xảy ra khi tiến trình chết giữa chừng**:

| | Terraform / OpenTofu | Pulumi | Crossplane | Helm | Argo CD | **UDP** |
| - | :-: | :-: | :-: | :-: | :-: | :-: |
| Provision hạ tầng cloud | ✓ | ✓ | ✓ | — | — | ✓ |
| Trạng thái giữ ở đâu | State file + lock | State backend | CR trong etcd | Secret trong cluster | Cache + Git | **Tag trên chính tài nguyên** |
| Chạy được khi **chưa có** cluster nào | ✓ | ✓ | — (chicken-and-egg) | — | — | ✓ |
| Không cần hiện vật riêng phải bảo vệ cho **mỗi tenant** | — | — | Một phần | — | — | **✓ (C3)** |
| Đúng khi khách **sửa tài nguyên ngoài luồng** | Cần `refresh` riêng | Cần `refresh` riêng | ✓ (reconcile liên tục) | — | ✓ (tự sync) | ✓ |
| Xử lý tài nguyên **do Kubernetes sinh ra** (ELB, ENI, EBS) | — | — | — | — | — | **✓ (C3)** |
| Khôi phục **không cần can thiệp tay** ở điểm crash K3 | — (phải `import`) | — | ✓ | không áp dụng | không áp dụng | **✓ (C3)** |
| Phát hiện drift **mà không tự ghi đè** | không áp dụng | không áp dụng | — (tự sửa) | Chỉ khi chạy `diff` | — (tự sync mặc định) | **✓ (C3)** |

**Cách đọc bảng (c):** UDP **không** hơn về tính năng provisioning — Terraform phủ rộng hơn nhiều lần về số loại tài nguyên. Bốn dòng in đậm là toàn bộ nội dung của C3, và cả bốn đều nói về **hành vi khi hỏng**, không về năng lực khi chạy tốt. Ba dòng đầu trong số đó là hệ quả trực tiếp của việc bỏ state file (ADR-08); dòng cuối là lựa chọn có chủ đích ngược với Argo CD. **E15** đo dòng "khôi phục không cần can thiệp tay", **E16** đo dòng "phát hiện drift mà không tự ghi đè".

**Cách đọc bảng này khi bảo vệ:** ba dòng in đậm là toàn bộ nội dung của C1. Dòng "auto-rollback ở mức flag" **không** phải đóng góp — sáu sản phẩm đã có, và nói ngược lại sẽ bị bác bằng một slide. Đóng góp là ba dòng còn lại, và cả ba đều có phép đo tương ứng: **E5** cho một-loop-hai-trục, **E14** cho cái giá của việc lấy tín hiệu từ hạ tầng, **E1** cho việc nó nằm trong IDP mà vẫn pluggable.

> **Quy trình kiểm chứng bắt buộc:** mỗi ô trong hai bảng trên phải dẫn tới **tài liệu chính thức** của nền tảng đó, và bảng phải ghi **ngày tra cứu** ngay dưới tiêu đề. Các nền tảng thương mại đổi tính năng theo quý: LaunchDarkly Guarded Rollouts ra mắt 05/2024 và nếu v3 của tài liệu này được viết trước đó thì mọi ô của cột đó đã sai. Ô nào không tìm được tài liệu công khai thì ghi "không rõ" chứ **không** ghi dấu gạch — gạch nghĩa là "đã kiểm chứng là không có", và đó là một khẳng định mạnh hơn nhiều so với "tôi không tìm thấy".

---

## 15. Chiến lược hạ tầng và chi phí

Ba cluster EKS/GKE/AKS chạy liên tục kèm Istio, ELK, Vault vượt xa mức miễn phí của cả ba nhà cung cấp. Riêng control plane EKS đã khoảng 0,10 USD/giờ, chưa tính node, NAT gateway và load balancer. Kế hoạch dưới đây giữ chi phí ở mức chấp nhận được cho một khóa luận mà không thu hẹp phạm vi đề tài.

### 15.1 Ba môi trường phát triển

| Môi trường | Hạ tầng | Dùng để | Chi phí |
| ---------- | ------- | ------- | ------- |
| **Local** | `kind` / `k3d` trên máy cá nhân + emulator AWS (Moto) + PostgreSQL trong Docker | Phát triển hằng ngày, unit + integration test, phần lớn adapter contract test | 0 |
| **CI** | `kind` trong GitHub Actions runner | Test tự động mỗi commit và hằng đêm | 0 (trong hạn mức GitHub Actions) |
| **Cloud thật** | EKS + GKE + AKS, **bật theo phiên** | Đo E2 (provisioning time), demo end-to-end, quay video, buổi bảo vệ | Tính theo giờ sử dụng |
| **Máy công khai** [v4.11; nền tảng đổi 06/12/2026] | Máy ảo Azure B2s_v2 (x86, 2 vCPU / 8 GiB, tín dụng tặng) + k3s một node, PostgreSQL trong cụm (không TLS trong mạng pod, NetworkPolicy `postgres-clients` chỉ cho năm client tới 5432; `/internal` của Service 1, Service 2 trên cổng riêng 3101, 3102, NetworkPolicy chỉ mở cho bên gọi (Plan #66), danh tính bên gọi bằng `TokenReview` và Pod Security `baseline` cho namespace `udp` (Plan #67) — §16, **[v4.12, Plan #64]**) | UDP cho người dùng thật qua Internet, luôn bật; CD từ GitHub | 0 thực tế trong tín dụng tặng (100 USD; budget alert + xóa máy sau đo) |

> **[v4.11, Plan #49, D-P37] Hàng Local và CI đã có hạ tầng; hàng Cloud thật KHÔNG dựng.** Người dùng đặt yêu cầu cứng: hạ tầng của dự án tốn đúng 0 đồng. `deploy/` (gói `@udp/deploy`): `pnpm deploy:up` dựng cụm `kind`, build image tại chỗ và `kind load` (tag `local`, không registry), sinh Secret `udp-secrets` một lần (tệp tạm 0600, không commit), áp overlay Kustomize `deploy/k8s/overlays/kind` — PostgreSQL 16 và Prometheus TRONG cụm (§15.3), job `udp-migrate` (migration, LOGIN + mật khẩu cho `udp_s1…3` từ Secret, seed), S1/S2/S3, Portal (nginx không root, proxy `/api`), sample-app trong namespace env dev của seed. Service chạy mã nguồn bằng `tsx` — bundle làm vỡ registry adapter khám phá bằng `import()` động (§5.3) và `node dist/...` chưa từng chạy được vì gói `@udp/*` xuất thẳng mã TS; `start` của ba service sửa theo, script `build` sinh `dist/` bỏ đi. `pnpm --filter @udp/deploy test` dựng overlay bằng `kubectl kustomize` và parse cấu hình cụm bằng CHÍNH schema env (tách ra `@udp/config/env-schema`, không tác dụng phụ) — cấu hình mà service từ chối là test đỏ, không phải pod crash. **[v4.12, Plan #63, D-P55] Câu này sai cho tới Plan #63:** mô hình ghép ConfigMap + Secret mà thiếu lớp kubelet tiêm biến service link (`CORE_BACKEND_PORT=tcp://…` từ Service cùng tên), nên test xanh trong khi pod thật crash ở lượt CI đầu. Nay mọi pod của bản triển khai mang `enableServiceLinks: false`, và `effectiveEnv` của `deploy/tests/kustomize.ts` theo đúng `pkg/kubelet` (`envFrom`, `env` kể cả `valueFrom`, rồi biến service link lấp khoá chưa có — của Service `kubernetes` bất kể cờ); trên manifest cũ nó đỏ đúng bốn khoá mà pod in ra. Script `make cloud-up`/`cloud-down` của §15.2 và mọi cluster EKS/GKE/AKS **không được dựng**: chúng tính tiền theo giờ; E2 và các số đo cần cloud thật vẫn ở sổ nợ.

> **[v4.11, Plan #52, D-P41] Hàng Máy công khai.** Người dùng đặt thêm: hạ tầng KHÔNG chạy trên máy của họ, vẫn đúng 0 đồng. Ba service là tiến trình chạy liên tục (worker pg-boss, watcher + SSE, vòng reconcile), nên chọn một máy ảo thay vì Vercel/Lambda — hai nền serverless đó đòi viết lại cả ba service, còn Lambda chỉ 0 đồng trong 6 tháng của gói Free. Máy gốc là Oracle Cloud Always Free; 06/12/2026 chuyển sang Azure B2s_v2 vì máy A1 canh suất nhiều tháng không lấy được; chạy trên Azure thật đã đo 07/12/2026 và ĐẠT (sổ nợ `vm-azure-real`, `docs/measurements/raw/vm-azure-real-20261207-1902.json`). Máy chạy k3s một node với CÙNG base Kustomize như kind (`deploy/k8s/overlays/vm`): PostgreSQL trong cụm (§15.3 — Supabase free đã dùng hết hai project cho dev và CI), Traefik có sẵn của k3s + cert-manager cấp chứng chỉ Let's Encrypt, một host với đúng bề mặt công khai của §9 (`/` Portal và `/api`, `/sdk` và `/ofrep` của Service 2, `/oidc` — issuer cho federation BYOC GCP/Azure, `/webhooks/flagger` của Service 3); `/internal`, `/metrics`, probe và Prometheus không có route. Không seed dữ liệu demo (mật khẩu seed nằm công khai trong repo), `MANAGED_CLOUDS` rỗng. Image build trên runner GitHub, đẩy GHCR với tag theo commit, máy kéo theo digest (`deploy/src/build-images.ts`); GHCR không tới được thì máy build tại chỗ. Sao lưu hằng ngày bằng `pg_dump` lên Azure Blob qua SAS chỉ tạo/ghi (`UDP_BACKUP_KIND=azure-sas`; dạng prefix cũ vẫn được hỗ trợ), bảy bản xoay vòng; bản dump không mang KEK (§4.3) nên người vận hành giữ `UDP_KEK_V1` riêng, và `vm-restore` khôi phục vào database mới rồi đổi tên hoán vị. Chi phí thực tế 0 trong tín dụng tặng: lượt đo thật chạy ở koreacentral (`provision.sh` mặc định eastasia; eastasia bị chính sách vùng của subscription chặn, southeastasia B2s hết suất `NotAvailableForSubscription`) — B2s_v2 0,104 USD/giờ × ~35,8 giờ chạy = 3,72 + IP tĩnh 0,005 USD/giờ × 37,1 giờ = 0,19 + đĩa E6 LRS 4,8 USD/tháng ≈ 0,32, tổng ≈ 4,23 USD trong 100 USD tín dụng, tính bằng giá lẻ Azure Retail Prices API × thời gian chạy vì Consumption API không trả `usageQuantity`/`pretaxCost` và CostManagement query trả 429 (số ước từ giá lẻ, không phải số hoá đơn; hoá đơn thật 0); chứng chỉ Let's Encrypt production (issuer `CN = YR2`, hạn 07/12/2026–07/03/2027) và `imageID` khớp digest GHCR 5/5 ở run `Deploy` 47894014645; hạ tầng dựng/xóa bằng `deploy/azure/provision.sh`/`teardown.sh` (chạy lại được; SAS sao lưu là user delegation 6 ngày, gia hạn bằng cách chạy lại script); budget alert `udp-vm-budget` (90 USD/tháng, cảnh báo Actual 50/80/100%) đã tạo và xóa resource group sau duyệt gộp PR ghi sổ giữ hóa đơn thật bằng 0; lịch tự tắt 18:00 UTC đang Disabled theo duyệt 07/12/2026 tới khi khép đo; runner GitHub và GHCR miễn phí cho repo public; Let's Encrypt và DuckDNS miễn phí. Rủi ro đã biết: B2s_v2 burstable cạn CPU credits thì máy ì; quên xóa máy thì tín dụng cạn dần — cả hai đều theo dõi được trong Azure Monitor và trang Credits. Cách dựng: `deploy/README.md`; spec: `docs/plans/plan52-spec.md`.

### 15.2 Nguyên tắc kiểm soát chi phí

| Nguyên tắc | Thực hiện |
| ---------- | --------- |
| **Không để cluster chạy qua đêm** | Script `make cloud-up` / `make cloud-down`; `Project.expires_at` mặc định 6 giờ ở môi trường đo đạc |
| **Node nhỏ nhất chạy được** | 2 node `t3.medium` / `e2-medium` / `Standard_D2s_v3`; Istio chạy chế độ tối giản (không bật đủ bộ add-on) |
| **Tận dụng credit** | AWS Educate / GCP Free Trial 300 USD / Azure for Students 100 USD — đăng ký **ngay đầu kỳ** vì trial có thời hạn theo lịch, không theo mức sử dụng |
| **Đo một lần, ghi lại đầy đủ** | Mỗi phiên đo E2 ghi log thô vào repo; không phải bật lại cluster mỗi lần cần số liệu |
| **Quét tài nguyên mồ côi** | `GET /admin/orphan-resources` + script quét theo tag `udp.project` chạy sau mỗi phiên |
| **Cảnh báo ngân sách** | Bật AWS Budgets / GCP Budget Alert / Azure Cost Alert ở ngưỡng thấp ngay từ ngày đầu |

### 15.3 Ràng buộc khi chọn nhà cung cấp PostgreSQL

Sau ADR-05, hệ thống **không còn bắt buộc** kết nối trực tiếp — lease và outbox chạy qua mọi pooler. Nhưng nếu muốn giữ `NOTIFY` làm bộ tăng tốc (đo trên Supabase: ~150ms thay vì ≤500ms), cần lưu ý:

| Nhà cung cấp | `LISTEN/NOTIFY` | Ghi chú |
| ------------ | --------------- | ------- |
| PostgreSQL trong Docker / trong cụm K8s | Có | Mặc định của môi trường dev và của bản triển khai demo. **[v4.11, Plan #52]** Cũng là database của máy công khai (§15.1) — cùng máy nên cả hai đường tăng tốc bật |
| Supabase cổng **5432** (session pooler) | Có | Dùng cổng này cho kết nối `LISTEN` (bằng role của service) và cho migration. `NOTIFY` thì phát được qua cả 6543 |
| Supabase cổng **6543** (pooler transaction mode) | **Không** | Dùng cho truy vấn CRUD thường; hệ thống vẫn đúng, chỉ mất đường nhanh |
| Neon endpoint pooled | **Không** | Ngoài ra autosuspend cắt kết nối `LISTEN` khi nhàn rỗi |
| Aiven / Railway / RDS | Có | Postgres luôn chạy, không autosuspend |

Cấu hình khuyến nghị khi triển khai: chuỗi **pooled** của từng role cho truy vấn thường (`DATABASE_URL_S1`, `DATABASE_URL_S2`), `DATABASE_URL_DIRECT` (owner, session) cho migration và pg-boss, và chuỗi **session của role** cho kênh `LISTEN` (`DATABASE_URL_S2_DIRECT`; **[v4.3]** `DATABASE_URL_S3_DIRECT` cho `rollout_intent`). Nếu chỉ có chuỗi qua pooler, đặt `CHANGEFEED_NOTIFY_ENABLED=false` và `ROLLOUT_INTENT_LISTEN_ENABLED=false`: hệ thống vẫn đúng, độ trễ nền 500ms và intent chờ vòng quét — để cờ bật mà thiếu chuỗi session thì cấu hình bị từ chối ngay lúc khởi động. Hai cờ tách nhau có chủ đích: cờ thứ nhất là công tắc đối chứng của phép đo E4 trên đường lan truyền cấu hình, cờ thứ hai chỉ đổi độ trễ xử lý intent. **[v4.12, Plan #64]** `UDP_DB_TLS_MODE` để mặc định `verify-full` với mọi database ngoài cụm; chỉ postgres kèm cụm đặt `disable`, và ConfigMap `udp-config` của cụm làm việc đó (T15, §16).

### 15.4 Rủi ro và phương án dự phòng

| Rủi ro | Phương án dự phòng |
| ------ | ------------------ |
| Hết credit trước khi bảo vệ | Toàn bộ demo chạy được trên `kind`; số đo cloud đã ghi lại từ trước và trình bày dưới dạng dữ liệu, không cần chạy trực tiếp |
| Không đăng ký được tài khoản Azure | Ghi rõ trong giới hạn; Azure Adapter vẫn hiện thực và test bằng mock + adapter contract test, chỉ thiếu số đo trên hạ tầng thật |
| Mạng ở hội trường bảo vệ không ổn định | Chuẩn bị video demo end-to-end đã quay sẵn, kèm bản chạy local |

---

## 16. Giới hạn đã biết (Accepted Limitations)

**Liệt kê tài khoản qua `POST /auth/register` [v4].** Endpoint trả **409** khi email đã tồn tại, nên gửi thử một email là biết nó đã đăng ký hay chưa. Đây là ghi nhận có chủ đích, không phải sót.

Không thể vừa không rò rỉ vừa dùng được nếu chưa có hạ tầng gửi mail: "luôn trả 201" sẽ nói dối người dùng thật — họ tưởng đã tạo tài khoản, rồi không đăng nhập được và không hiểu vì sao. Cách đúng là trả **202 kèm xác thực email cho MỌI lần đăng ký**, và với email đã tồn tại thì gửi thư "có người vừa thử đăng ký bằng địa chỉ này" — nhưng nó đòi hạ tầng mail chưa có.

Giảm thiểu hiện tại: rate limit của `/auth/*` đếm theo **cả IP lẫn tài khoản được nhắm tới** (email băm), nên dò hàng loạt tốn kém hơn nhiều so với đếm theo IP đơn thuần. `POST /auth/login` thì **không** rò rỉ: thông báo lỗi hợp nhất và có `dummyVerify` sinh theo đúng `BCRYPT_ROUNDS` để hai nhánh tốn thời gian tương đương.

Địa chỉ khi có mail: chuyển `/auth/register` sang 202 + xác thực email, và gỡ mục này.


| Giới hạn | Lý do chấp nhận | Hướng mở rộng |
| -------- | --------------- | ------------- |
| Adapter phải nằm trong image của UDP — không nạp adapter từ nguồn ngoài lúc chạy | Registry **tự phát hiện** adapter trong thư mục nên thêm adapter không sửa file nào ngoài nó (§5.3, I28), nhưng vẫn cần build lại image. Nạp code lạ lúc chạy là bài toán bảo mật riêng | Marketplace adapter có ký số, kiểm bằng chính bộ contract test §13.2 |
| Cô lập tenant ở mức namespace, không phải mức kernel | Cô lập mạnh hơn cần gVisor/Kata hoặc cluster riêng mỗi tenant — vượt phạm vi. Mô hình BYOC vốn đã tách theo tài khoản cloud | Cluster riêng mỗi tenant, hoặc sandbox runtime |
| KEK đọc từ biến môi trường ở môi trường lab | KMS thật cần tài khoản cloud thường trực; cấu trúc `kek_version` đã sẵn sàng cho KMS | Chuyển sang AWS/GCP/Azure KMS, đổi cấu hình không đổi schema |
| MTTD bị chặn dưới bởi `scrape_interval + metricWindow + analysisInterval` | Vòng quét của Service 3 là 5 giây nên không phải nút thắt, nhưng Prometheus scrape 15–60s và cửa sổ metric phải đủ rộng để tỉ lệ có ý nghĩa. Đây là giới hạn của **nguồn dữ liệu**, không phải của reconciler, và nó áp cho Flagger/Argo y hệt — nên E5 giữ ba cơ chế ở **cùng tham số** để so sánh công bằng | Prometheus alerting webhook đẩy ngược thay vì poll; hoặc exemplar/remote-write độ trễ thấp |
| Warm-up mặc định 100 request có thể không đạt khi traffic thấp | Cấu hình được; `max_duration_seconds` bảo đảm không treo vô hạn | Warm-up động theo mẫu traffic lịch sử |
| `ATTRIBUTE_SPLIT` chỉ định tuyến, không có suy luận thống kê | A/B testing đúng nghĩa cần thiết kế thực nghiệm — là một đề tài riêng | Tính cỡ mẫu, kiểm định ý nghĩa, sequential testing |
| Canary analysis dựa trên technical metrics | Đủ để chứng minh cơ chế auto-rollback; `MetricsProvider.custom()` đã mở sẵn đường | Business metrics qua custom exporter |
| Rollback không xử lý migration cơ sở dữ liệu | Rollback schema là bài toán độc lập; chuẩn expand/contract là trách nhiệm của ứng dụng | Kiểm tra tương thích schema trước khi rollout |
| Không xử lý sticky session ở tầng L7 | Consistent hashing đã cho tính nhất quán ở tầng ứng dụng | Session affinity ở ingress |
| Golden Path (mẫu dự án + hook telemetry) chỉ Node.js và Python | Đủ để demo; hook telemetry là phần cần port sang ngôn ngữ khác. **[v4.12, Plan #61]** ĐÓNG GÓI thì không còn giới hạn này: Buildpacks build Node.js, Python, Go, Java, .NET, Ruby, PHP, web tĩnh; ngôn ngữ khác (Rust…) build bằng Dockerfile của repo | Mẫu và hook cho Java, Go, .NET |
| **[v4.12, Plan #61 61d-2b-1] Tekton: Trusted Deploy chỉ chạy khi lượt chạy dùng đúng ServiceAccount** | `Pipeline` của Tekton không khai được ServiceAccount (nó là trường của `PipelineRun`, mà UDP chưa sinh `PipelineRun` vì chưa có Tekton Triggers — xem dòng trên), nên SA chỉ nằm trong chú thích lệnh `tkn pipeline start … --serviceaccount udp-builder` ở đầu tệp. Chạy thiếu cờ đó thì pod dùng SA `default` ⇒ `sub` sai ⇒ lời báo bị từ chối 401 (**fail-closed**, không phải deploy không kiểm). Để lần đỏ đó truy được, hàng audit `cicd.webhook.rejected` ghi **chủ thể nhận được** | Tekton Triggers: lúc đó UDP sinh `PipelineRun` và đặt được `taskRunTemplate.serviceAccountName` |
| **[v4.12, Plan #61] Tekton chưa tự chạy: lượt build và lượt rebase khởi bằng `tkn`** | UDP chưa cài Tekton Triggers (EventListener cần lộ endpoint vào cluster của khách); tệp pipeline in sẵn lệnh `tkn` và giờ rebase gợi ý | Tekton Triggers + CronJob tạo PipelineRun |
| **[v4.12, Plan #61] Drone build Dockerfile cần repo Trusted** | Drone không đặt seccomp cho từng bước, nên BuildKit không root chạy `privileged` trong namespace `udp-build`; Buildpacks không cần quyền gì | Runner Drone hỗ trợ securityContext theo bước |
| **[v4.12, Plan #61] Lịch rebase của GitLab, CircleCI, Drone tạo trong cài đặt của CI** | Ba CI này không khai lịch trong tệp pipeline; mục Đóng gói chỉ đúng chỗ, giờ và lệnh | — |
| **[v4.12, Plan #61] Ký bằng KMS thật chưa chạy** | Lệnh ký của sáu CI qua `bash -n` và bộ hợp đồng; cổng deploy kiểm bundle thật của cosign; job `signing-e2e` ký bằng khoá tệp (cùng lệnh, khác giá trị `--key`). Gọi KMS của ba cloud bằng thông tin đăng nhập liên kết từ JWT của CI cần tài khoản cloud thật. Sổ nợ: `signing-kms-real` | Chạy lượt `signing-kms-real` cùng `packaging-real` |
| **[v4.12, Plan #61 61d-2b-1] Trusted Deploy của ba CI trong cụm KHÔNG chứng minh nhánh** | Token của Jenkins, Tekton và Drone là bound ServiceAccount token, và token đó **không mang claim repo hay ref** nào. Thêm nữa quyền tạo pod trong `udp-build` đến từ RBAC của chart CI chứ không từ UDP, còn nội dung pipeline là tệp trong repo của khách. Nên lớp này chứng minh "lời báo đến từ một pod build trong cụm của đúng project này" — không chứng minh commit, không chứng minh nhánh; với ba CI đó, kẻ kiểm soát repo vượt được **cả** cổng chữ ký của 61d-1 vì khoá KMS cũng chỉ ràng theo cùng chủ thể. Luật nhánh do tệp pipeline giữ, và Portal nói đúng câu đó ở mục CI/CD | Một claim do UDP đặt vào token (cần Tekton Triggers hay một bộ ký trong cụm), hay bước báo chạy trong pod do UDP tạo |
| **[v4.12, Plan #61 61d-2a] `aud` của CircleCI không buộc token vào đúng project** | Đã đọc tại tài liệu CircleCI: `aud` mặc định LÀ `ORGANIZATION_ID`, và đổi nó cần một tính năng riêng ở mức tổ chức chứ **không đặt được trong `config.yml`**. Nên với CircleCI, `aud` chỉ chặn dùng chéo tổ chức: mọi job trong cùng tổ chức đều có token mang đúng `aud` đó, và việc buộc token vào project dựa HOÀN TOÀN vào claim `oidc.circleci.com/project-id`. GitHub và GitLab không có điểm yếu này vì `aud` của chúng là địa chỉ webhook tuyệt đối | CircleCI mở custom audience ở mức project, hay UDP đòi thêm một claim riêng |
| **[v4.12, Plan #61 61d-2a] Chưa chạy với token do nhà cung cấp THẬT phát** | Lõi xác minh có 22 ô tất định (khoá sinh trong tiến trình, đồng hồ tiêm vào, `fetch` tiêm vào) và đưỡng webhook có 7 ô tích hợp trên database thật, nhưng ba thứ chỉ một lượt với nhà cung cấp thật chứng minh được: `aud` thật khớp chuỗi renderer in ra, `exp − iat` thật của từng nhà cung cấp, và JWKS thật lấy được qua `createEgressFetch` kể cả sau một lượt xoay khoá. Sổ nợ: `trusted-deploy-real` | Cần UDP có địa chỉ công khai; không tốn tiền |
| **[v4.12, Plan #61 61d-2b-1] Chưa chạy với token do một API server THẬT phát** | Lõi xác minh có 12 ô tất định (khoá RSA và EC sinh trong tiến trình, danh sách thuật toán tiêm vào, cổng đọc cụm tiêm vào), `issuerKeys` có 4 ô trên một transport giả, và đường webhook có 5 ô trên database thật; nhưng bốn thứ chỉ một cụm thật chứng minh được: ClusterRoleBinding mặc định của EKS/AKS/GKE có thật sự cho `udp-tooling` đọc hai đường dẫn đó, danh sách thuật toán thật của chúng, `jti` có mặt thật, và chuỗi `iss` thật bằng chuỗi discovery khai. Sổ nợ: `trusted-deploy-cluster` | Chạy cùng lượt `packaging-real`; không tốn thêm tiền |
| **[v4.12, Plan #61 61d-2b-0] Project đã chạy script danh tính trước 03/10/2026 phải chạy lại** | GitHub đổi hình chủ thể JWT: từ 15/07/2026 mọi repo **mới tạo, đổi tên, hay chuyển chủ** phát `sub` = `repo:<owner>@<ownerId>/<name>@<repoId>:ref:…` thay vì hình theo tên (changelog GitHub 23/04/2026). Script của UDP giờ tin CẢ HAI hình — hình theo tên vẫn an toàn vì chỉ repo có trước mốc đó và chưa đổi tên mới phát được nó — nhưng vai trò IAM và federated credential đã tạo bằng **script cũ** chỉ tin hình theo tên, và UDP không có quyền sửa chúng từ xa. Hệ quả: repo mới tạo, mới đổi tên hay mới chuyển chủ sẽ không đẩy và không ký được cho tới khi chủ tài khoản cloud chạy lại script. Mục Đóng gói nói đúng câu đó dưới script | Một lượt provision lại danh tính do UDP chủ động, khi UDP có quyền IAM trong tài khoản khách (hiện không, và cố ý không — QĐ-6) |
| **[v4.12, Plan #61 61d-2b-0] GitHub + Azure: tối đa 10 nhánh** | Azure cho **20** federated identity credential mỗi managed identity và FIC cổ điển **không có ký tự đại diện**; bản "flexible" có ký tự đại diện thì chưa nhận CircleCI và chưa dùng được qua `az` (tài liệu Microsoft, 18/09/2026). Mỗi nhánh của GitHub tốn 2 credential (hình tên + hình bất biến) nên trần thật là 10 nhánh, tức `main` cộng 9 environment không phải production. Vượt trần thì script **dừng ở dòng đầu** với câu nói rõ, không tạo nửa vời | Azure mở FIC linh hoạt cho nhiều issuer hơn, hay UDP nhóm nhánh theo tiền tố |
| **[v4.12, Plan #61 61d-3c] BA adapter chưa cài được chart của mình, và đó là lỗi `values` chứ không phải lỗi ghim** | Cổng `chart:check` (mới ở đợt này) tìm ra **tám** ghim chart không tải về được. Năm cái sửa xong trong đợt (`mysql-operator`, `zipkin`, `snyk-monitor`, `raw`, repo của `sealed-secrets` — mỗi cái đối chiếu `index.yaml` **và** `values.yaml` thật). Ba cái còn lại cần đổi `values` của adapter hay đổi nguồn chart: (a) `spinnaker` — chart 2.2.7 **không có khoá `kayenta` nào** và template không tham chiếu `.Values.kayenta`, nên `kayenta.metricsStore` mà adapter đặt sẽ không có tác dụng; (b) `tekton-pipeline` — chart 1.15.3 không có `controller.replicas` và annotation của nó là `controller.pod.annotations`, nên sửa đúng phải đổi `tektonConfigSchema`, tức một knob cấu hình **đã lưu** của project; (c) `secrets-store-csi-driver-provider-gcp` — chart **chưa bao giờ** phát hành lên repo Helm nào (tài liệu của Google cài từ thư mục `charts/` trong git). Vì sao không sửa version cho đủ xanh: **Helm bỏ qua khoá nó không biết trong im lặng**, nên sửa version mà giữ `values` sai biến một lỗi ỒN (job đỏ, domain không deploy) thành một lỗi IM LẶNG (chart cài xong, cấu hình vô tác dụng, Portal báo ACTIVE) — đó là thoái cấp. Ba cái nằm trong `KNOWN_BROKEN_CHARTS`, một đường cơ sở **hai chiều**: mục đã biết hỏng không làm job đỏ, còn mục đã HẾT hỏng thì làm job đỏ để ai đó xoá lời miễn trừ | Đổi `values` của Spinnaker sang `halyard.additionalConfig`; đổi `tektonConfigSchema` kèm một lượt di trú cấu hình đã lưu; cho provider GCP một nguồn khác (bundle manifest) hay bỏ companion |
| **[v4.12, Plan #61 61d-3c] Bản vá chart KHÔNG làm cổng tuần đỏ, và đó là một quyết định** | Đo thật 03/10/2026 trên 52 repo upstream: **29/73** ghim có bản vá cùng dòng ngay lượt chạy đầu (cert-manager `v1.16.1→v1.16.5`, jenkins `5.7.2→5.7.27`, istio `1.23.2→1.23.6`…), và 24 ghim nữa có dòng mới hơn. Mỗi bản vá chart đòi một lượt nâng cấp §8.6 đầy đủ (bump `adapter_version` + `upgradesFrom` mang định nghĩa cũ), nên 29 mục không ai dọn trong một tuần, và 52 repo upstream tái sinh hàng đợi liên tục. Để `chart-update` làm job đỏ là dựng đúng cái mà `toolchain-check.ts` đã cấm bằng chữ (*"báo dòng mới mỗi tuần như một lỗi thì job đỏ vĩnh viễn và không ai nhìn nữa"*) — và nó còn chôn luôn tín hiệu của 20 ghim image. Cổng chỉ đỏ vì `broken`, `shape`, `repo-gone`: ba thứ nghĩa là ghim **không cài được** | Một lịch nâng chart có người phụ trách; khi đó `chart-update` thành việc có chủ và đỏ được |
| **[v4.12, Plan #61 61d-3c-2] `--fix` cố ý KHÔNG tự sửa năm nhóm ghim** | `pnpm toolchain:fix` soạn sẵn bản vá cho ghim **dữ liệu thuần** của `@udp/config` và ghi ba đầu của cùng một bất biến (bảng, `FROM` của Dockerfile Golden Path, bảng chép cứng của bản xem thử Portal). Năm nhóm bị loại tường minh, mỗi nhóm một lý do đã kiểm ở nguồn: finding `moved`/`broken` (tag giữ nguyên mà digest đổi — có thể là một lần đẩy đè, đúng sự cố Trivy 03/2026 mà việc ghim theo digest sinh ra để chống); `STEP_IMAGES` (không là chuỗi literal — sửa là CHÈN vào `pins` cộng đổi `latest`, tức đổi **mặc định cấu hình domain**); `actions.checkout` (ghim theo SHA commit); `cosign` (bản mới phải kéo `sigstore/sigstore` ≥ v1.10.10 — nâng tự động có thể KÝ SAI, một lỗi chỉ lộ ở cổng deploy); và `images.builder`/`images.buildkit` (ba hằng vệ tinh `builderUser`/`cnbPlatformApi`/`buildkitUser` đi thẳng vào pod build mà không cổng nào canh quan hệ). Và `--fix` **không mở pull request**: PR mở bằng `GITHUB_TOKEN` không kích hoạt workflow nào, còn `build-smoke` bỏ qua `pull_request`, nên PR đó sẽ có zero phép kiểm máy | Một cổng cho ba hằng vệ tinh của builder; đọc `go.mod`/SBOM của bản cosign mới; và nếu cần PR thì bằng PAT/GitHub App, sau khi `build-smoke` mở cho PR cùng repo |
| **[v4.12, Plan #61 61d-3c] Phép đo khoá `values` chỉ phủ 29%** | `measure:chart-values` so khoá cấp 1 mà adapter đặt với `values.yaml` **và** template của chart thật. Đo được **24/84** cặp release-chart, **0 lệch**; 60 bỏ qua: 42 vì `configSchema` không parse được `{}` (phép đo không bịa cấu hình hợp lệ — cấu hình thật nằm trong `contract.test.ts` của từng adapter, không export), 11 vì không đọc được chart (ghim hỏng), 7 vì `deploy` không SUCCESS. Nên câu đúng là "trong 24 cặp kiểm được thì không cặp nào lệch", KHÔNG phải "mọi adapter đều đúng khoá" | Export fixture của từng `contract.test.ts` (hay một `validConfig` trên `AdapterFixture` dùng chung) để phép đo chạy được với cấu hình thật của cả 72 adapter |
| **[v4.12, Plan #61 61d-3c-2] Cổng cưỡng chế F3 có rồi, nhưng nó đọc MÃ NGUỒN chứ không đọc cụm** | §8.6 nói đổi chart là bump `adapter_version` kèm `upgradesFrom` mang định nghĩa cũ, và từ 61d-3c-2 có cổng cưỡng chế (`pnpm --filter @udp/design-lint chart-bump`, chạy trên khoảng commit của mỗi lượt CI; miễn trừ cho một ghim chưa bao giờ tải được bằng dòng `Ghim-hỏng: <chart>` trong thông điệp commit). Giới hạn còn lại: cổng chỉ thấy **mã ở HEAD**. Một project đang chạy `adapter_version` CŨ có thể đã mất đường hạ về mà cổng không biết — ví dụ chart của `upgradesFrom` bị upstream xoá (`chart:check` canh đúng điều đó, nhưng chỉ cho ghim đóng băng mà MÃ còn khai). Và không có nơi nào đếm `adapter_version` đang CHẠY trên cụm của khách so với bản máy chủ nạp: `GET /domains/:type/versions` tính đúng việc đó cho MỘT project, nhưng không có mức hệ thống | Một truy vấn mức hệ thống trên `DomainConfig` đưa vào báo cáo tuần — nó là bề mặt mới của Service 1, không thuộc một cổng CI chỉ đọc mã |
| **[v4.12, Plan #61 61d-3b] Admission chữ ký image chạy ở `Audit`, chưa `Deny`** | Hình policy đã kiểm theo CRD THẬT của Kyverno (phép đo `kyverno-crd`: 3/3 hợp lệ, kiểm ngược ĐẠT) và **hành vi lúc chạy đã đo đạt** trên cụm kind có registry zot TLS (06/12/2026, `raw/cluster-m5-20261206-0205.json`, Kyverno 1.19.2): image đã ký ⇒ pass thật, chưa ký ⇒ đúng một vi phạm ở cả `containers`, `initContainers` và ephemeral container, project khác không bị bắt oan, `spec` không đổi, CT-2 hai pha đạt. `Deny` vẫn chưa bật vì `validationActions` chưa phải cấu hình của project: bật `Deny` toàn cục mà sai vì một nguyên nhân chưa biết sẽ chặn **mọi pod của mọi project** — đúng điểm chết mà AC-12 cấm. Ở `Audit` chế độ hỏng xấu nhất là báo cáo sai, và nó quan sát được qua `PolicyReport`. Bảo đảm hệ thống không giảm: cổng deploy của 61d-1 vẫn từ chối image chưa ký khi `enforce` bật | Đưa `validationActions` thành cấu hình của project (mặc định vẫn `Audit`) theo đề xuất riêng; bật `Deny` là lựa chọn của từng project sau khi cấu hình đó có |
| **[v4.12, Plan #61 61d-3b] Admission CHO QUA image không thuộc repository của project** | `matchImageReferences` của Kyverno loại image không khớp ra khỏi `images.*`, nên image lạ không bị policy đòi chữ ký — ngược với cổng deploy 61d-1 vốn **từ chối** nó (QĐ-16). Chặn được thì cần một policy **thứ hai** dạng catch-all, mà policy như vậy sẽ đòi chữ ký ở image nền của chính nền tảng (istio, Flagger, exporter) và chặn cụm. Hai lớp bù nhau: đường deploy của UDP vẫn từ chối image lạ; admission chỉ phủ đường đi vòng qua Service 1 | Một danh sách image nền được bảo trì (và một chỗ cho khách thêm vào), rồi policy catch-all |
| **[v4.12, Plan #61 61d-3b] Hạ Kyverno về 1.0.0 là BỎ lớp admission chữ ký** | `upgradesFrom` mang đủ định nghĩa của bản 1.0.0, và bản đó không có policy chữ ký nào — đúng ngữ nghĩa của một lần hạ về. Hệ quả hiện ra trong test (`contract.test.ts`: `customPolicies` rỗng sau `restoreTo`). Bảo đảm còn lại: cổng deploy 61d-1 | Không cần — hạ về là thao tác của người, và họ phải biết nó bỏ gì |
| **[v4.12, Plan #61] CircleCI trên Azure chưa ký được, và sau 61d-3 hệ quả đó LỚN HƠN** | Chủ thể JWT của CircleCI mang id người chạy, federated credential của Azure đòi khớp đúng (bản "flexible" chưa nhận CircleCI); mục Ký image nói lý do, image deploy như trước, không chữ ký. **[61d-3c-2]** Sau khi Kyverno kiểm chữ ký lúc admission, tổ hợp này mất **cả hai** lớp chữ ký: không có chữ ký để cổng deploy 61d-1 kiểm, và không có policy admission (vì `signedImagesOf` trả `null` khi project không ký được). Đó là một thoái cấp **có kiểm soát và nói ra**, không phải một lỗ: thoái cấp im lặng sẽ là sinh policy đòi chữ ký cho một project không bao giờ ký — ở `Audit` là mọi pod vi phạm vĩnh viễn, và nó dạy người đọc bỏ qua báo cáo. Một ô tích hợp trên database thật khẳng định đúng điều đó (`packaging.integration.test.ts`) | Xem quyết định [03/10/2026] về 61d-2b-2: ba thiết kế đã phân tích, cả ba đổi một nguyên tắc hay đòi bootstrap lại mọi cụm, nên không thuộc Plan #61 |
| **[v4.11, Plan #48] Quét repo chỉ GitHub và GitLab (gitlab.com)** | API công khai, chi phí 0 và host gọi đi cố định (không SSRF); Bitbucket, GitLab tự host, Gitea cần thêm nguồn. Repo lớn hơn trần một lượt quét cho phát hiện `unknown` thay vì kết luận | Thêm `RepoSource` cho host khác; quét bằng CLI chạy trong CI của khách |
| Import Existing Repo chỉ phát hiện và đề xuất | Giảm rủi ro tự sửa code của người dùng | Tự tạo PR thêm dependency và hook |
| Cloud Adapter chỉ provision K8s cluster + network cơ bản | Đủ để chứng minh kiến trúc pluggable | Serverless, managed database |
| `CLIENT` key phải gọi mạng cho **mỗi** lần đánh giá, không có local evaluation dưới 1ms | Đánh đổi có chủ đích của ADR-03: rule không rời server là điều kiện để không rò danh sách người dùng. Bù lại bằng bulk evaluate một lần cho mọi flag, cache theo `(configVersion, hash(context))`, và SSE `mode=notify` để chỉ gọi lại khi cấu hình đổi | Edge worker đánh giá gần người dùng, giữ nguyên tính chất "rule không tới trình duyệt" |
| **Khách xóa tag `udp.key` VÀ sổ mất `provider_id` cùng lúc thì adapter tạo trùng** | Đây là kịch bản còn lại duy nhất mà hai đường tra cứu độc lập của §4.5 cùng hỏng: crash đúng ở điểm K3 (trước khi ghi `provider_id`) rồi khách xóa tag trước khi worker resume. Xác suất thấp, và Terraform ở kịch bản tương đương cũng tạo trùng hoặc báo lỗi phải sửa tay | Đường tra cứu thứ ba theo tên tất định cho mọi loại tài nguyên, không chỉ những loại không cho gắn tag lúc tạo |
| **Không có bước xem trước dạng `terraform plan`** | `estimateCost()` và thứ tự `ResourceStep` hiển thị ở bước Preview là một dạng plan thu gọn, không phải diff đầy đủ giữa trạng thái hiện tại và mong muốn. Với luồng "tạo mới" thì đủ; với "sửa hạ tầng đã có" thì không | Sinh diff từ `listTaggedResources()` so với tập `ResourceStep` mong muốn |
| **`lookup()` tốn thêm một lời gọi API cho mỗi step** | Kể cả lần chạy đầu khi chắc chắn chưa có gì. Vài trăm mili-giây trên thao tác 10 tới 20 phút; đo và báo cáo tách riêng ở E2 | Bỏ qua `lookup()` ở lần chạy đầu khi sổ hoàn toàn trống, đổi lấy việc mất an toàn nếu sổ trống vì lý do khác |
| **Domain Adapter phát hiện drift nhưng không tự sửa, khác với Cloud Adapter tự hội tụ** | Khác biệt có chủ đích chứ không phải thiếu nhất quán (§5.2): trôi cấu hình tooling thường là người vận hành cố ý vá nóng, còn VPC biến mất giữa lúc provisioning thì chỉ có một cách đọc. Phải giải thích được điểm này khi bảo vệ | Chế độ tự sửa bật được theo từng domain, kèm cửa sổ thời gian cho phép |
| **Canary FLAG_LEVEL luôn là hai variant** [v4.2] | Rule của rollout phải là phân phối **đúng hai** variant (`[{on: p}, {off: 100000 − p}]`, §2.2); rule ba variant trở lên bị Service 3 HOLD với lý do rõ ở `last_decision`, không đoán — vì tăng một variant làm dịch khoảng của mọi variant đứng sau (mục ngay dưới) và "canary" theo §7.2 là hai mẫu của cùng quần thể | Chiến lược theo tập variant có thứ tự, khi có nhu cầu thật |
| **Rollout đã kết thúc có thể giữ chỗ trong trần 3 flag tracked tới khi Service 2 hồi phục** [v4.3] | Gỡ nhãn là một lần ghi qua S2; khi S2 chết (đúng ca kill-switch) lệnh gỡ hỏng, và lưới quét của S3 thử lại mỗi `untrackSweepMs` cho tới khi S2 sống lại. Nhãn thừa trong khoảng đó chỉ tốn cardinality, không làm sai kết quả | Cho kill-switch ghi luôn `is_tracked` — cần thêm một quyền hẹp nữa cho S3, chưa đáng khi S2 chết là sự cố P1 được xử lý trong phút |
| **Distribution nhiều hơn hai variant không sticky tuyệt đối** | Mô hình khoảng tích lũy: tăng trọng số một variant làm dịch khoảng của mọi variant đứng sau, nên người dùng có thể chuyển giữa hai variant mà không ai đụng tới (§6.4). Chấp nhận được vì canary luôn là hai nhánh, và đây là hành vi chung của LaunchDarkly cùng các hệ tương tự | Cấp cho mỗi variant một không gian hash riêng, đổi lấy việc mất khả năng biểu diễn phân phối tổng bằng 100% |
| **Nhãn `ff` chỉ gắn cho tối đa 3 flag mỗi environment** | Trần cứng để cardinality cộng thêm chứ không bùng nổ (§6.6, đo ở E14). Rollout thứ tư bị từ chối kèm lý do | Nhãn động theo flag đang rollout với TTL, hoặc chuyển sang exemplar |
| **Flag đánh giá sau khi response đã gửi, hoặc trong job nền, không được gắn nhãn** | Không có request store để ghi vào. Chỉ mất phần *attribution theo request*, counter của `MetricsHook` vẫn có. Ảnh hưởng: C1 không phủ được flag chỉ dùng trong worker nền | Store theo job, hoặc đo ở tầng khác cho workload không phải HTTP |
| **C1 yêu cầu ứng dụng cài middleware của UDP và dùng `UDPFeatureFlagProvider`** ([v4.7] hook do provider tự gắn) | Không có cách nào biết một request đã chạy nhánh nào của flag mà không có sự hợp tác của ứng dụng. Golden Path tích hợp sẵn; `Import Existing Repo` phát hiện và hướng dẫn; `probe()` chặn tạo rollout nếu thiếu middleware (pha 1) và S3 không áp bậc đầu khi chưa thấy nhãn `ff` (pha 2, [v4.4]), nên **không bao giờ chạy mù** | Auto-instrumentation qua eBPF hoặc OTel agent |
| **[v4.11, Plan #40] Environment đã có lịch sử không xoá được** | `audit_logs` và `deployment_events` giữ environment bằng `Restrict` — xoá cứng thì hoặc mất lịch sử, hoặc phải UPDATE bảng append-only. Environment từng có SDK key, deploy hay bật tắt flag vì thế chỉ đổi được cờ (`isProduction`, `autoDeploy`); xoá được là environment tạo nhầm chưa dùng | Lưu trữ (archive) environment: ẩn khỏi Portal, gỡ phần cluster, thu hồi khoá, giữ hàng và lịch sử (§17) |
| **[v4.4→v4.11] Lát cắt Luồng 5** | **[v4.11, Plan #46]** FLAG_LEVEL đủ cột §7.2: CANARY và ATTRIBUTE_SPLIT (không tự quyết, promote = đổi default variant); BLUE_GREEN ở FLAG_LEVEL "không áp dụng" nên 422 là THIẾT KẾ, không phải thiếu. Còn SERVICE_LEVEL: S1 trả 422 vì S3 chưa có executor — tạo được một rollout không bao giờ chạy là nói dối người dùng. **[v4.11, Plan #51, D-P40] Đã làm:** SERVICE_LEVEL với Argo Rollouts và Flagger, udp-driven và tool-driven, mọi ô ma trận §7.2 mà công cụ làm được; ô còn lại 422 kèm lý do. Chạy với controller thật trên cluster: Sổ nợ: `service-level-cluster` | Chạy lượt `service-level-cluster` khi có một cluster mà S1 vào được |
| **[v4.4→v4.11] Prometheus TRONG cluster và Service 3 còn đọc metric qua `PROMETHEUS_URL` chung** | [v4.11, Plan #31] S1 đã chọn nguồn theo binding `metrics.query` của environment: Datadog/New Relic/Dynatrace đi thẳng API của nhà cung cấp qua egress guard với khoá mở trong bộ nhớ. Còn lại hai chỗ: Prometheus/VictoriaMetrics trong cluster tenant chỉ tới được qua API-server service proxy (ADR-06), và S3 chưa chọn nguồn theo binding (cần mở bí mật của tool ngoài S1). Truy vấn SaaS trên tài khoản thật: Sổ nợ: `saas-metrics-real` | **[v4.11, Plan #39, D-P30] Đã làm:** S3 nhờ S1 đo theo binding của environment; nguồn trong cluster đi `proxyService` với truy cập cluster được nhớ theo hạn token. Còn lại: truy vấn thật qua proxy trên cluster của khách (`I32-cluster`) — [v4.12, Plan #68] mới chỉ đo chiều âm: traffic gọi Service ngoài `udp-system` bị API server trả 403 |
| **[v4.4] Probe theo lưu lượng: app gần như không có traffic không qua được** | Pha 1 và pha 2 đòi series TĂNG trong 5 phút (`probeWindowSeconds`); một workload dev không có request nào trong 5 phút bị báo "chưa xuất metric" (pha 1) hoặc HOLD (pha 2). Đổi lại, series cũ của rollout trước không mở nhầm cổng | Tạo chút traffic trước khi rollout; hoặc cửa sổ probe theo cấu hình |
| **[v4.4] Mỗi flag tối đa một rollout sống** | Nhãn `ff` theo flag, không theo workload: hai rollout cùng flag trên hai workload không tách được bằng metric | Nhãn kèm workload nếu có nhu cầu thật |
| **[v4.5] Audit của Luồng 4 tin người làm do Service 1 khai** | S2 ghi `actor_user_id`, IP, UA theo header của lời gọi đã qua bí mật nội bộ; bên giữ bí mật đó giả được người làm (cùng giới hạn của §12 T12) | Xác thực nội bộ bằng SA token + TokenReview (§12 T12) - **[v4.12, Plan #67]** xong: chỉ Service 1 (SA `core-backend`) gửi được header người làm tới route ghi của Service 2, nhưng Service 1 bị chiếm vẫn giả được; còn lại: ký người làm kèm request |
| **[v4.5] Sửa rule ở production không hỏi xác nhận hai bước** | Một rule 100% đổi giá trị người dùng production nhận, như bật flag. Không hỏi vì rule được sửa thường xuyên, PUT đã mang optimistic lock, và Portal hiện diff trước khi lưu — hỏi gõ key mỗi lần lưu sẽ bị người dùng gõ theo phản xạ | Quy trình duyệt (approval) cho thay đổi production |
| **[v4.5] Tắt flag khi đang rollout không bị chặn** | Tắt là kill-switch của người vận hành, phải luôn làm được. Hook ngừng gắn nhãn nên probe pha 2 và phân tích của S3 HOLD tới khi bật lại hoặc rollback | Portal cảnh báo khi tắt một flag đang có rollout |
| **[v4.6] OFREP lộ tập key flag và là oracle thành viên** | Khoá CLIENT công khai theo thiết kế: bulk trả mọi flag không-DRAFT của project (kể cả flag chỉ dùng ở backend, và bia mộ); gửi `targetingKey` tuỳ ý rồi đọc kết quả là dò được danh sách USER_BASED/segment. Giảm nhẹ bằng hai lớp rate limit, không `ruleId` | Cờ "chỉ server" theo flag; tách khoá CLIENT theo nhóm flag |
| **[v4.6] Đổi định dạng snapshot buộc dừng cả Service 2 lẫn Service 3** | Hai writer cùng tính `config_hash` bằng `@udp/flag-snapshot`; một bản cũ còn sống ghi hash định dạng cũ và replica mới đo ra lệch. Ngoại lệ có chủ đích của "replica trước, writer sau"; quy trình: dừng hai service → migrate → `rehash` → khởi động | Phiên bản định dạng trong hash để hai bản sống song song |
| **[v4.6] Phân tích ReDoS có thể từ chối pattern an toàn** | `recheck` trả `unknown` khi hết 1 giây phân tích — bị từ chối như `vulnerable`. Pattern đó phải viết lại | Trần phân tích theo cấu hình |
| **[v4.5→v4.11] Luồng 4 ở Service 1 đủ route §9** | **[v4.11, Plan #44] Đã đủ:** PUT variants và promote là hai route cuối. `DELETE …/flags/:flagId` đã BỎ khỏi §9 — flag không bao giờ bị xoá (§6.7). Còn lại một giới hạn: đổi `flagType` không có route (chỉ có nghĩa khi DRAFT, §6.7) | Route đổi kiểu cho flag DRAFT, khi có nhu cầu thật |
| **Chỉ Node.js và Python có middleware + store** | Java/Go/.NET cần port `AsyncLocalStorage`/`contextvars` sang cơ chế tương ứng. Đây là phần duy nhất của C1 phụ thuộc ngôn ngữ | SDK và middleware cho Java, Go, .NET (§17) |
| **[v4.7→v4.11] Provider Python** | **[v4.11, Plan #47] Đã có** (§6.8 "Bản Python"): lõi viết lại bằng Python, tương đương KIỂM bằng vector do lõi Node sinh và bằng phép so chéo ngôn ngữ với Service 2 thật. Còn lại: regex chỉ nhận ngữ pháp khả chuyển (D-P35). **[v4.12, Plan #62]** Kênh phát hành đã có (`publish.yml`, trusted publisher + attestation PEP 740, §6.8); còn nợ một lượt publish thật — Sổ nợ: `sdk-publish-real` | SDK ngôn ngữ khác dùng lại cùng tệp vector |
| **[v4.7] Không có `anonymousFallback: "sticky-session"`** | Provider phía server không có nguồn session ổn định cho khách vô danh; tự sinh id trong tiến trình là sticky giả (mỗi replica một id). Khách vô danh bị bỏ qua ở rule distribution (§6.4) | Ứng dụng tự đặt `targetingKey` = id phiên của nó |
| **[v4.7→v4.12] Provider chưa phát hành npm** | [v4.8] Tarball đóng gói và kiểm tiêu thụ ngoài monorepo đã có (§6.8). **[v4.12, Plan #62]** Gói hết `private`, có giấy phép Apache-2.0 và metadata đầy đủ; kênh phát hành đã có (`publish.yml`, OIDC + provenance). Còn nợ **một lượt publish bootstrap bằng tay**, vì npm không cho đăng ký trusted publisher cho gói chưa tồn tại — Sổ nợ: `sdk-publish-real` | Khi gói đã lên registry: `npm stage publish` (chốt duyệt bằng 2FA ở registry, **từ chối được** — mạnh hơn `environment`, nhưng cần npm ≥ 11.15.0 và nó đăng một version giữ chỗ công khai `0.0.0-stage`) |
| **[v4.12, Plan #62] Tên trong kho khác tên phát hành, và tên phát hành không có scope** | Scope `@udp` không lấy được: npm đã có package `udp@1.0.0` và org với package dùng chung một không gian tên; đổi scope nội bộ thì đổi một quy ước mà tám ô ranh giới dựa vào (§3.1, §6.8). Giá phải trả: hai tên cho một thứ (`pnpm -C packages/openfeature-provider` nhưng `npm install udp-openfeature`), và **không có vùng chống nhận lầm**: `@udp/*` cho miễn nhiễm typosquat trong scope, còn `udp-openfeature-provider`, `udp_openfeature`, `udpopenfeature` thì để trống | Chiếm sẵn các biến thể gần nhất sau lượt publish đầu; scope của chính tài khoản (`@<github-user>/…`) nếu một ngày cần namespace |
| **[v4.12, Plan #62] Lockstep version chỉ cưỡng chế được TRONG kho** | Hai SDK đi cùng một số version, và một ô của `package-boundaries.test.ts` giữ điều đó cùng với hai ghim của Golden Path. Nhưng người tiêu thụ cài hai gói **rời nhau** — hai **dự án registry khác nhau trùng tên** `udp-openfeature`, npm và PyPI, không liên thông — từ hai khoảng (`^0.1.0` và `>=0.1,<1`), nên họ trộn được hai version lệch — và lúc đó I26 chéo ngôn ngữ chỉ còn bảo đảm cho **cặp cùng số version**, vì tương đương được kiểm bằng CÙNG MỘT tệp vector của một version | Ghim hẹp ở template (`~0.1.0` / `==0.1.*`) nếu một ngày hai bản lệch ngữ nghĩa thật |
| **[v4.12] Không có tuỳ chọn fail-closed ở provider** | Flag thường bọc đường đi CHÍNH của ứng dụng, nên fail-closed biến một sự cố của UDP thành một sự cố của khách. Mất kết nối ⇒ fail-static (I34): giá trị cuối tiếp tục phục vụ, và đánh giá trước snapshot đầu trả `PROVIDER_NOT_READY` với giá trị mặc định trong code (§6.8). Đây là một **quyết định**, không phải thiếu sót — và nó được viết ra ở trang gói npm/PyPI, không chỉ ở đây | Không có: một tuỳ chọn ở provider mà OFREP không có là I26 vỡ bằng cấu hình |
| **[v4.7] Nhãn `namespace` và `service_name` phụ thuộc cấu hình scrape** | Middleware không phát `namespace` (Prometheus gắn khi scrape) và lấy `service_name` từ `OTEL_SERVICE_NAME`; job scrape thiếu `namespace` hoặc tên lệch `workloadName` thì truy vấn của Service 3 rỗng. [v4.8] Job `sample-app` gắn `namespace` của env dev seed; test `prometheus-config.test.ts` giữ cấu hình khớp seed | Cluster thật: `namespace` lấy từ `__meta_kubernetes_namespace` qua relabel |
| **[v4.8] E3, E4 là số dev-geometry** | Máy đo dùng chung (RAM trống ~1 GiB) và database ở Singapore: E3 micro-benchmark nhiễu, E4 bị RTT database lấn át | Sổ nợ `docs/measurements/kiem-chung-con-no.md`: E3-quiet (máy yên), E4-ci (cùng vùng database) |
| **[v4.8] E5, E6, E14-Prometheus chưa chạy thật** | Cần Prometheus + ba service + hai sample-app + tải; hai nhánh service-level của E5 còn chặn bởi CODE (executor SERVICE_LEVEL chưa có) — **[v4.11, Plan #51]** hết chặn bởi code; còn cần cluster có công cụ (`service-level-cluster`) | Harness, đăng ký trước và runbook đã có — chạy khi có hạ tầng (sau #24 adapter) |
| **[v4.7] `http_route` có thể mất tiền tố khi router lồng gọi `next(err)`** | Middleware đọc `req.baseUrl + req.route.path` lúc response kết thúc; Express trả `baseUrl` về router cha khi lỗi rời router lồng | Tuỳ chọn `routeOf` cho app tự quyết |
| **Chế độ `agent` của ADR-06 được thiết kế nhưng không hiện thực trong phạm vi khóa luận** | `direct` đủ cho EKS/GKE/AKS mặc định và cho toàn bộ phép đo §14. Cả hai chế độ nằm sau cùng một interface `ClusterAccess` nên bổ sung sau không đổi luồng nghiệp vụ | Hiện thực `udp-agent` cho tenant yêu cầu cluster private |
| **Phát hiện trôi cấu hình không tự sửa** | Trôi thường là người vận hành cố ý vá nóng lúc sự cố; tự ghi đè lúc 3 giờ sáng biến một sự cố thành hai (§8.6) | Chế độ tự sửa bật được theo từng domain, kèm cửa sổ thời gian cho phép |
| Chưa hỗ trợ prerequisite flag (flag phụ thuộc flag khác) | Ít dùng trong phạm vi khóa luận; `SEGMENT` đã phủ phần lớn nhu cầu tái sử dụng | Thêm đồ thị phụ thuộc giữa flag |
| Flag list chưa có full-text search ở tầng DB | `limit` + `search` đủ với quy mô hiện tại | PostgreSQL full-text search |
| Đánh giá DX với mẫu thuận tiện n = 10–15 | Không thể tiếp cận nhóm developer chuyên nghiệp quy mô lớn | Khảo sát diện rộng, kiểm định thống kê |
| Độ trễ lan truyền cấu hình 500ms khi không có `NOTIFY` (ADR-05) | Đổi lấy khả năng triển khai ở mọi nhà cung cấp; vẫn dưới ngưỡng người dùng cảm nhận | Rút ngắn chu kỳ poll, hoặc thay `ChangeFeed` bằng Redis Streams khi E9 cho thấy cần |
| **[v4.1]** Thêm một `change_type` (như `rule.ramped`) không tương thích ngược với replica đang chạy | Replica phiên bản cũ gặp giá trị lạ sẽ rơi về snapshot — vẫn đúng, chỉ chậm hơn một vòng poll, đúng lời hứa "tầng 2 không thể làm hỏng trạng thái" của ADR-05; sau 3 lần là ngắt mạch tầng 2 của environment đó 5 phút | Triển khai **replica (bên đọc) trước, writer sau**; mỗi lần thêm `change_type` đều phải theo thứ tự này |
| Chuyển giao chậm tối đa 60 giây khi worker chết (lease) | Đánh đổi cố hữu của lease so với advisory lock | Rút ngắn lease và tăng tần suất gia hạn |
| Polling nền chạy liên tục kể cả khi hệ thống nhàn rỗi | Chi phí truy vấn không đáng kể, nhưng database không bao giờ ngủ | Chu kỳ poll thích ứng: giãn ra khi không có thay đổi |
| `ConfigChangeLog` giữ 7 ngày | Đủ cho mọi kịch bản replica offline hợp lý | Tăng thời gian giữ, hoặc chuyển sang lưu trữ lạnh |
| **[v4.1]** Một SERVER key ở chế độ polling phục vụ tối đa khoảng 50 tiến trình mỗi replica | Hạn mức `/sdk/config` là 100 lần/phút/khoá (§2.2) còn polling fallback gọi mỗi 30 giây; có từ khi dựng `/sdk/config`. Stream SSE không bị giới hạn này vì có limiter riêng | Tách khoá theo nhóm dịch vụ, hoặc nâng hạn mức theo số tiến trình khai báo |
| **[v4.1]** Trần stream và limiter tính theo TỪNG replica | Bộ đếm nằm trong bộ nhớ tiến trình; trần thực tế nhân theo số replica | Kho đếm dùng chung (Redis) khi cần trần toàn cục |
| **[v4.1→v4.9]** Stream của khoá thu hồi đóng ngay qua outbox, nhưng fail-open khi database không đọc được | **[v4.9]** Đường thường là dòng `sdkkey.revoked` trong outbox: replica thấy là đóng stream ngay (≤ 1 vòng poll). Khi database không đọc được thì cả poller lẫn vòng kiểm 5 giây đều không phán được, và vòng kiểm GIỮ stream (fail-open) tới khi database về — chọn giữ chứ không đóng, vì một sự cố của database không nên biến thành một lần ngắt hàng loạt SDK đang chạy đúng | Kho trạng thái khoá dùng chung (Redis) để phán được cả khi database mất |
| **[v4.9] Stats là CẬN DƯỚI — mù tới khoảng 75 giây** | 60 giây chu kỳ báo cáo của provider cộng 15 giây chu kỳ flush của Service 2. Một ứng dụng vừa gọi flag xong vẫn có thể archive được trong cửa sổ đó; và ứng dụng đặt `reportStats: false` thì vô hình hoàn toàn với chốt archive | Báo cáo đẩy ngay khi số đếm vượt ngưỡng; hoặc chốt archive hỏi thêm một vòng |
| **[v4.9] OFREP bulk không đếm** | Một lời gọi bulk trả MỌI flag không-DRAFT của project; đếm nó là đếm mọi flag mỗi lần tải trang, và khi đó không flag nào bao giờ `UNUSED`. Hệ quả: flag chỉ dùng qua khách web trông như không ai gọi — Portal cảnh báo `clientTrafficUnobserved` cho environment có CLIENT key được dùng trong 30 ngày | Đếm theo flag mà lời gọi bulk THẬT SỰ đọc, nếu OFREP có cách khai điều đó |
| **[v4.9] Khoá SERVER bị lộ làm bẩn stats của environment đó** | Số đếm đi cùng đường xác thực với `/sdk/config`, nên ai giữ khoá đều báo cáo được. Ảnh hưởng dừng ở mức cảnh báo stale (không có đường nào từ stats sang cấu hình) và không rời khỏi environment đó | Ký báo cáo theo tiến trình; hoặc chỉ nhận `flagKey` có trong snapshot của khoá (đã làm) cùng trần theo khoá |
| **[v4.9] Rotate khoá không có ân hạn** | Thu hồi có hiệu lực ngay, và rotate = tạo khoá mới rồi thu hồi khoá cũ; khoảng giữa hai bước do người vận hành tự giữ | Cột `expires_at` cho khoá, và thu hồi hẹn giờ |
| **[v4.9] Tổ hợp `in` cực trị nhận 413, và segment ở trần `userIds` vượt trần TỔNG** | Body ghi segment có trần 16 MiB: mọi body hợp lệ theo schema ở trần `userIds` đều lọt, nhưng tổ hợp `in` lớn hơn thế nhận 413 chứ không phải 422 — một mã về KÍCH THƯỚC, không về nội dung. Và một segment 10 000 `userId` toàn ký tự BMP 3 byte (khoảng 7,7 MB khi jsonb in ra) vượt trần tổng 4 MiB mỗi project ⇒ 422 `QUOTA_EXCEEDED` ngay cả khi project đang trống | Trần theo độ phức tạp thay vì theo byte; hoặc nén danh sách `userId` |
| **[v4.9] Crash của Service 2 mất tối đa 15 giây số đếm** | Bộ đếm nằm trong bộ nhớ replica giữa hai lần flush. Số đếm là dữ liệu THỐNG KÊ cho một cảnh báo tính theo 30 ngày, nên mất 15 giây không đổi kết luận nào | Ghi trước vào bảng đệm rồi gộp — đổi lấy đúng hot-row contention mà việc gộp sinh ra để tránh |
| **[v4.9] Mốc `activated_at` backfill có thể muộn hơn sự thật** | Flag ACTIVE có trước v4.9 lấy mốc từ audit kích hoạt gần nhất, không có thì `updated_at`. Sai lệch chỉ theo MỘT chiều: mốc muộn hơn thật ⇒ `UNUSED` đến TRỄ, không bao giờ đến sớm — không có cảnh báo dương tính giả | Không cần: tự hết sau 30 ngày kể từ khi migration chạy |
| **[v4.9] Khoá CLIENT công khai gọi OFREP một-flag đều đặn giữ được flag ở trạng thái vừa được đánh giá** | Khoá CLIENT vốn công khai theo thiết kế (ADR-03) và OFREP một-flag ĐƯỢC đếm, nên bất kỳ ai cũng chặn được archive một flag và giữ nó khỏi `UNUSED` vô hạn. Không rò dữ liệu, chỉ làm nhiễu cảnh báo cleanup | Đếm tách theo loại khoá, và cho chốt archive chỉ xét lượt của khoá SERVER |
| **[v4.9] Mỗi lần sửa segment ghi payload đầy đủ vào outbox của MỌI environment** | Snapshot của mọi environment đều chứa mọi segment, nên delta phải tới mọi environment. Chi phí: tới 4 MiB nhân số environment cho MỘT lần sửa, giữ 7 ngày (§2.2) — và đó chính là lý do `CHANGE_FEED.maxDeltaBytes` có ngưỡng rơi về snapshot | Payload tham chiếu (chỉ id) rồi replica đọc lại — đổi lấy một truy vấn mỗi lần áp delta |
| **[v4.9] Múi giờ lệch nửa giờ chỉ chính xác ở mức bucket giờ UTC** | Bucket là giờ UTC, nên với `Asia/Kolkata` (+05:30) hay `Australia/Adelaide` (+09:30), một ngày ĐỊA PHƯƠNG gom 24 bucket lệch nửa giờ so với nửa đêm địa phương thật. Sai số tối đa là một nửa bucket ở mỗi đầu cửa sổ | Bucket nửa giờ, đổi lấy gấp đôi số hàng |
| **[v4.10] Lưới K1..K10 chạy trên cloud MÔ PHỎNG, không trên emulator AWS** | Lưới giết tiến trình ở từng điểm cần một cloud có hành vi lỗi điều khiển được (nhất quán cuối của tagging, `DependencyViolation`, phân trang dở). Cloud mô phỏng của §13.2 cho đúng những hành vi đó và chạy được trên máy 7,7 GiB RAM không Docker; Emulator AWS phải chạy được trên máy 7,7 GiB không Docker (Moto đạt điều này; LocalStack — lựa chọn ban đầu — cần Docker engine và ≥ 2,5 GB RAM trống, và từ 2026.03 bắt token nên không còn là emulator độc lập chạy tự do). Sổ nợ: `I31-localstack`, `I31-aws` | Đã chạy lại đúng lưới đó trên emulator AWS độc lập (Moto) 04/12/2026 — 50/51 ô xanh, verdict ĐẠT (`I31-localstack` đã trả); còn chạy trên một tài khoản AWS thật (`I31-aws`); harness không đổi vì adapter là cổng |
| **[v4.10] KEK trần đúng HAI version** | Hàng ngay trên đã nói KEK đọc từ biến môi trường; hàng này nói cái trần mà việc đó kéo theo. `UDP_KEK_VERSION` nhận 1 hoặc 2, và `rewrapDek()` chỉ biết đường đi giữa hai version đó. Trần là có chủ đích: một bảng version mở cần một nơi lưu KEK cũ (KMS hoặc Vault), còn ở lab thì "nơi lưu" là chính cấu hình process — version thứ ba chỉ làm tăng số bí mật nằm trong đó mà không thêm một tính chất nào. Cấu trúc `kek_version` của lược đồ thì không có trần, nên đây là trần của HIỆN THỰC, không của thiết kế | Chuyển KEK sang KMS; lúc đó version là một tham chiếu khoá, không phải một biến môi trường |
| **[v4.10] Registry dùng `import()` động, nên thêm bundler vào kho là vỡ** | Auto-discovery đọc thư mục lúc chạy rồi `import()` theo `pathToFileURL(...).href`. Một bundler (esbuild, webpack) gom mã thành một file sẽ làm `readdir` trên thư mục nguồn trả về rỗng, và registry im lặng thấy **không có adapter nào** — không lỗi, chỉ là một catalog trống. Chỗ này là đánh đổi trực tiếp của chỉ số "0 file" | Nếu cần bundle: sinh một file manifest lúc build từ cùng phép quét thư mục, và cho registry đọc manifest khi nó tồn tại |
| **[v4.10] `sslmode=require` sẽ đổi nghĩa ở `pg` v9 / `pg-connection-string` v3** — **[v4.12, Plan #64] không còn ảnh hưởng**: `sslmode` bị gỡ khỏi mọi chuỗi kết nối trước khi tới `pg`, TLS do `UDP_DB_TLS_MODE` quyết định (T15) | Đã đo (R24-1): bản hiện tại coi `require` là "mã hoá, không kiểm chứng chứng chỉ"; bản sau sẽ kiểm chứng, nên một chuỗi kết nối đang chạy sẽ **đổi hành vi** khi nâng thư viện — và nó đổi theo chiều an toàn hơn nhưng có thể làm dừng dịch vụ | Trước khi nâng: đổi sang `sslmode=verify-full` kèm CA của Supabase, hoặc `no-verify` tường minh nếu vẫn chấp nhận |
| ~~`POST /projects/:id/members` đòi người được mời **đã có tài khoản**~~ — **[v4.11, Plan #55] đã gỡ** | Người chưa có tài khoản giờ được mời bằng **đường dẫn** (bảng `invitations`, D-P48): "Mời" trên Portal thêm thẳng người đã có tài khoản, còn email chưa có tài khoản thì nhận một đường dẫn `/invite#<token>` dùng một lần, hạn 7 ngày | — |
| **[v4.11, Plan #55] UDP không tự gửi thư mời** | Lời mời là một đường dẫn mà người mời tự chuyển (chat, mail của chính họ): yêu cầu cứng chi phí hạ tầng bằng 0 loại một dịch vụ mail (tài khoản có thể tính tiền, bí mật SMTP phải giữ). Hệ quả cần nói thẳng: "nhận chỉ khi email trùng" dựa vào quyền sở hữu email, mà UDP chưa xác thực email lúc đăng ký (cùng lý do ở đầu §16) — ai cầm được đường dẫn VÀ đăng ký trước bằng đúng email chưa có tài khoản đó thì nhận được lời mời. Giảm thiểu: token 256 bit chỉ đi qua kênh người mời chọn, hạn 7 ngày, thu hồi được, mời lại vô hiệu đường dẫn cũ, và audit `invitation.accept` ghi tài khoản đã nhận; vai mời được không bao giờ là OWNER | Khi có máy chủ mail 0 đồng: gửi chính đường dẫn đó qua mail, và xác thực email lúc đăng ký — lúc đó "email trùng" mới là bằng chứng sở hữu |
| **[v4.11, Plan #50] Không đo được E2, và E9 mới có hai pha** | E2 (provisioning time) cần ba cloud thật — tính tiền theo giờ, trái yêu cầu chi phí 0 (D-P37). E9 chạy mỗi đêm trên cụm kind của CI (rỗi và 1 000 SDK nối SSE); nhánh 100 rollout đồng thời cần ≥ 34 environment có workload vì trần 3 flag track mỗi env (§6.6), quá sức runner miễn phí; hai pha ADR-05 (CPU `config_hash` ở env nghìn flag, khoá `NOTIFY` dưới tải ghi) cần env lớn và tải ghi. Sổ nợ: `E2`, `E9` | Commit artifact E9 của lượt đêm đầu tiên; E2 và các pha còn lại khi có hạ tầng được phép tốn tiền |
| **[v4.11, Plan #50] Dựng cụm, E2E rút gọn và E9 chỉ chạy được ở CI** | Máy dev (7,7 GiB RAM) không chạy được Docker engine; `pnpm deploy:up` lần đầu chạy thật là ở job `kind` sau lần push đầu tiên. Manifest, cấu hình cụm (qua schema env) và nối dây CI đã có test tại chỗ; phần còn lại chỉ lộ trên cụm thật | Job `kind` in trạng thái cụm (`pnpm --filter @udp/deploy diagnose`) khi đỏ. **[v4.12, Plan #63]** Lượt push đầu (PR #1) cho thấy `deploy:up` chưa từng dựng cụm (`up` là bí danh `pnpm update`) và pod crash vì biến service link — đã sửa, kèm cổng; lượt xanh thật còn nợ. Sổ nợ: `ci-github-green` |
| **[v4.11, Plan #53] Chuỗi RED của SaaS mới kiểm bằng response mẫu** | Chuỗi RED của Prometheus đã đo trên cụm thật (03/12/2026, `raw/cluster-m1-20261203-0625.json`: ba chuỗi khớp PromQL tay 61/61 điểm, điểm rỗng là `null`, Grafana mở đúng bằng lệnh port-forward). Ba nhà SaaS vẫn parse response mẫu theo tài liệu của họ; số đo thật cần khoá API của Datadog, New Relic, Dynatrace. Sổ nợ: `monitoring-saas-real` | Chạy lượt SaaS khi có khoá của ba nhà |
| **[v4.11, Plan #54] Câu do máy chủ tự sinh vẫn là tiếng Việt khi Portal ở English** | Portal dịch mọi chữ của nó và mọi MÃ máy chủ trả (I37); còn lại những câu máy chủ tự viết từ dữ liệu: ~~lý do quyết định của vòng phân tích (`last_decision.reason`, Service 3)~~ (**[v4.12] đã xong, Plan #60 QĐ-1**: `last_decision.detail` và `rollout_events.reason_detail` mang mã + số; chỉ còn lý do vận hành như lỗi gọi Service 2), gợi ý của lần quét repo và ghi chú Golden Path (Service 1), `lastError.message` của job (thông điệp lỗi của nhà cung cấp cloud). Dịch chúng nghĩa là máy chủ trả mã + tham số thay cho câu ở từng chỗ | Khi một câu trong số đó cần hai ngôn ngữ: đổi chỗ sinh ra nó sang mã + tham số, như `serviceLevelIssueOf` và `canaryPairOf` đã làm |
| **[v4.12, Plan #63] Bộ test đầy đủ trên CI chạy tuần tự ~64 phút, với một chỗ chờ** | Bộ test chạy trên một database dùng-một-lần của project Supabase gói free (§13.5): ngân sách 60 kết nối, một lượt dùng ~33, nên các gói chạy lần lượt và hai lượt không chạy song song (group `udp-ci-scratch-database`). GitHub chỉ giữ MỘT lượt chờ trong một group: lượt chờ cũ bị lượt mới thay — một lượt push-main đang chờ sau lượt PR có thể bị lượt đêm thay, và khi đó `Deploy` không chạy cho commit đó. Concurrency cấp workflow đã ngừng huỷ lượt của `main` (D-P55) | Chạy lại job bị huỷ; project CI gói trả phí (nới ngân sách kết nối) thì chạy được hai lượt song song. Sổ nợ: `ci-github-green` |
| **[v4.12, Plan #64]** **Máy công khai: đường pod → PostgreSQL không mã hoá** | Postgres kèm cụm (`postgres:16-alpine`) không bật SSL, nên cụm đặt `UDP_DB_TLS_MODE=disable` và ba service, job migrate, pg-boss nói plaintext trong mạng pod của k3s một node. Rủi ro giới hạn ở kẻ đã có chỗ đứng trong node hoặc mạng pod — ngoài máy, postgres chỉ có Service ClusterIP, không mở cổng nào, và **[v4.12, Plan #65]** NetworkPolicy `postgres-clients` chỉ cho năm loại pod của namespace `udp` (ba service, Job `udp-migrate`, CronJob `udp-backup`) tới cổng 5432 - pod khác trong `udp` và pod của namespace khác bị chặn, đo ở job `kind` và `vm`. Đánh đổi có chủ ý (spec Plan #64 §5): bật SSL cho postgres kèm cụm đòi cả chuỗi quản lý chứng chỉ cho traffic không rời node | Gỡ khi: postgres kèm cụm có chứng chỉ (cert-manager đã có trong cụm) và cụm chuyển về `verify-full` với CA đó; biện pháp bù trong lúc chờ: NetworkPolicy `postgres-clients` (**[v4.12, Plan #65]**, đã làm) |
| **[v4.12, Plan #64]** **I29 chỉ kiểm một chiều** | Lúc khởi động core-backend ném khi adapter khai domain không có hoặc đã tắt trong catalog; chiều ngược không được kiểm. Gỡ hết adapter của một domain khỏi cây thì domain đó vẫn `is_available = true`, nhưng không BẬT MỚI được: catalog dựng từ registry nên domain ấy không có tool nào, và `resolveTarget` từ chối tool không có trong registry (422 `unknown-tool`) (**[v4.12, Plan #65]** sửa: bản trước ghi "Portal vẫn cho bật"). Project ĐÃ bật domain đó thì khác: job áp domain, chuyển phiên bản adapter và quét trôi thất bại vì không còn adapter cho cấu hình đang chạy | Kiểm chiều ngược lúc khởi động (domain đang dùng được mà registry không có adapter nào) cùng với việc đổi cách gỡ domain: gỡ khỏi bản khai trước, gỡ adapter sau |
| **[v4.12, Plan #65; Plan #66; Plan #67]** **`/internal/*`: phần còn lại sau ba lớp** | Ba lớp có: cổng nội bộ và NetworkPolicy theo nhãn bên gọi (Plan #66); token chiếu của ServiceAccount + `TokenReview` với ValidatingAdmissionPolicy `udp-internal-identity` khoá ba ServiceAccount và Pod Security `baseline` cho namespace `udp` (Plan #67, D-P59); bí mật dùng chung. Phần còn lại: (1) chiếm node - đọc được tệp token của mọi pod trên node; (2) quyền cấp cụm (`escalate` trên `clusterroles`, sửa policy); (3) mã của chính bên gọi bị chiếm, hay registry image bị chiếm; (4) pod `hostPath` ở namespace KHÁC `udp` trên cùng node (Pod Security chỉ đặt cho `udp`; k3s không có mặc định cấp cụm); (5) bên gọi không xác thực bên nhận - lý do dài hạn cho mTLS; (6) `edit` vẫn `impersonate` được ba SA - đó là danh tính API (quyền đọc, `tokenreviews: create`), không phải token `/internal`. Đánh đổi: API server thành phụ thuộc trên đường dữ liệu nội bộ (CRUD flag, kill-switch) - kết quả dương được dùng tiếp tới 60 giây khi API server vắng, không bao giờ khi nó trả lời "không"; pod bên gọi bị xoá thì token của nó bị từ chối sau khoảng 50 giây (ân hạn dừng pod, bộ nhớ của API server và của verifier) | (1)-(3) ngoài T12; (4) gỡ khi cụm có cấu hình Pod Security mặc định cho mọi namespace; (5) gỡ bằng mTLS giữa các service |

---

## 17. Hướng phát triển tương lai

- **Marketplace adapter:** adapter do cộng đồng đóng góp, nạp được lúc chạy mà không build lại image, có ký số và kiểm chứng bằng chính bộ test hợp đồng ở §13.2. Registry đã tự phát hiện adapter trong thư mục (§5.3) nên phần còn thiếu là mô hình phân phối và tin cậy, không phải cơ chế nạp
- **Hiện thực chế độ `agent` của ADR-06:** `udp-agent` giữ stream gRPC ra ngoài cho tenant không cho phép API server có endpoint public. Interface `ClusterAccess` đã tách sẵn nên luồng nghiệp vụ không đổi
- **BYOC multi-tenant quy mô lớn:** HashiCorp Vault với namespace riêng từng tenant
- **A/B testing đúng nghĩa:** tính cỡ mẫu, kiểm định ý nghĩa thống kê, sequential testing chống peeking, và tự động dừng khi đủ bằng chứng
- **Business metrics trong canary analysis:** exporter cho KPI nghiệp vụ (tỉ lệ chuyển đổi, doanh thu/phiên); `MetricsProvider.custom()` đã sẵn sàng
- **Gợi ý ngưỡng bằng học máy:** đề xuất `errorRate`/`stepPercent` từ dữ liệu rollout lịch sử của chính project
- **DORA metrics dashboard đầy đủ:** hiện đã tính được từ Event Store; bổ sung biểu đồ xu hướng và so sánh giữa các project
- **Lưu trữ environment** [v4.11, Plan #40]: environment đã có lịch sử không xoá được (§16) — trạng thái "đã lưu trữ" ẩn nó khỏi Portal và SDK, gỡ phần cluster, thu hồi khoá mà vẫn giữ hàng cho audit và DORA
- **Prerequisite flags và đồ thị phụ thuộc flag**
- **Scheduled rollout:** hẹn giờ bắt đầu, tự tạm dừng ngoài giờ hành chính
- **Tích hợp GitOps hai chiều:** lưu toàn bộ cấu hình domain và flag vào Git; thay đổi trên Portal tạo PR thay vì ghi thẳng DB
- **Multi-region:** provision cluster ở nhiều region của cùng một cloud
- **Tách Cloud Adapter thành service riêng** nếu tải provisioning cần scale độc lập
- **SDK cho nhiều ngôn ngữ hơn:** Java, Go, .NET — kèm telemetry hook tương ứng
- **Cô lập tenant mạnh hơn:** vCluster hoặc cluster riêng cho mỗi tenant

---

_UDP Technical Design Document v4.0_

**[v4.2] Đóng ADR-05 ở trạng thái mạnh nhất (12/09/2026):** đường nạp snapshot của Service 2 từ 9 truy vấn Prisma trong transaction `RepeatableRead` thành **một câu lệnh SQL** (957ms → 77ms trên env seed; §6.3), với golden hash do code cũ tính làm oracle cho I15c; I19 có thêm chốt cấu trúc đếm truy vấn (đúng 2 cho một vòng tick ở chế độ `snapshot`), I21 thành nghĩa đen; ngân sách chờ pool chuyển xuống tầng adapter cho mọi truy vấn (`DB_POOL.acquireTimeoutMs`, hết hạn ⇒ 503); migration `public_schema_hardening` thu hồi quyền mặc định của nền tảng trên schema `public` và I22 kiểm cả `pg_default_acl` lẫn ACL schema (§13.5).

**[v4.2] Service 3 — nền tảng của C1 (12/09/2026):** `udp-progressive-delivery-controller` dựng theo đúng §7.1 với bốn lớp an toàn (lease `FOR UPDATE SKIP LOCKED` theo `now()` của database, fence trước side effect, `If-Match: "<sessionId>:<version>"` sang Service 2, `updateIfVersion`), `decide()` là hàm thuần với ba ngưỡng §7.4 và sáu vấn đề §7.5, canary FLAG_LEVEL hai variant qua `PATCH /internal/rules/:id` của Service 2 thật, intent §7.6 xử lý trước phân tích kể cả khi PAUSED, DEPENDENCY_DOWN sau `rollbackRetrySeconds`. Package `@udp/metrics-provider` tách riêng: `PrometheusMetricsProvider` (đọc `scrapeLagSeconds` từ `/api/v1/targets`, NaN/Inf/rỗng ⇒ `hasData = false`) và `FakeMetricsProvider` cho test. Ba thay đổi ở tầng dữ liệu: `udp_s3` có `UPDATE (processed_at)` trên `rollout_events` với trigger chỉ cho đặt một lần trên hàng intent; `baseline_percentage` do Service 1 ghi lúc tạo; `last_decision` có `breach`, `breachStreak`, `breachAt`. Một lỗi của chính bản thiết kế v4.1 được test tích hợp phát hiện và sửa ở §7.1/§7.5: chuỗi "liên tiếp" nối từ `prev.at` không bao giờ tới 2 khi nhịp đo ngắn hơn cửa sổ, tức auto-rollback không bao giờ nổ với cấu hình mặc định — nay nối từ `breachAt`. Chưa dựng, ghi ở §3.3: kill-switch I30 phần (a), `LISTEN rollout_intent`, SERVICE_LEVEL, ATTRIBUTE_SPLIT/BLUE_GREEN, ADR-06. Hai chỗ chính bản thiết kế được sửa theo QA: hết hạn tổng thể kiểm TRƯỚC nhánh PAUSED/PENDING (§7.1), và `metric_snapshot` của `RolloutEvent` cùng hình với `latestMetricSnapshot` của §9 (§2.2) thay vì hình v3 cũ.

**[v4.3] Đóng vòng C1 giữa Service 2 và Service 3 (16/09/2026):** package `@udp/flag-snapshot` tách khỏi S2 để kill-switch tính `config_hash` bằng cùng một đoạn code (golden hash không đổi); `trackedFlags` có nơi lưu (`flag_env_configs.is_tracked`), từ vựng `rollout.tracked`/`rollout.untracked`, phần tử stream `kind: "trackedFlags"`, và ba route `track`/`untrack` (một theo config) — `untrack` bỏ qua khi config còn session chạy, mọi quyết định đưa ra dưới khoá environment và không đổi gì thì transaction lùi; kill-switch I30 phần (a) dựng xong với chốt fencing phía database (ghi session trong cùng transaction) và quyền hẹp thứ tư `flag_env_configs.updated_at`; trigger `UDP04` cưỡng chế thứ tự `weights`; `writeWithOutbox` ghi outbox bằng INSERT thô không `RETURNING`; bộ tăng tốc LISTEN chuyển vào `@udp/db` dùng chung, Service 3 nghe `rollout_intent` qua `DATABASE_URL_S3_DIRECT` với cờ riêng; reconciler có semaphore theo tiến trình và `wake()`; Service 3 gỡ nhãn khi đóng session và bằng lưới quét theo config. Ba agent QA tìm ra trước khi code và đã sửa trong plan: lệnh `untrack` muộn gỡ nhãn của rollout mới, trigger thứ tự chặn nhầm lần sửa priority trên hàng cũ, kill-switch thiếu chốt fencing phía database, `trackedFlags` sắp theo collation `en_US`, và `wake()` vượt trần kết nối.

**[v4.4] Luồng 5 ở Service 1 — tạo rollout, probe hai pha, intent (22/09/2026):** module `rollout` của S1 (§3.1): tạo FLAG_LEVEL/CANARY với `baseline_percentage` = trọng số hiện tại làm tròn XUỐNG (rollback không bao giờ tăng phơi nhiễm), `current_traffic_percentage` khởi tạo = baseline, lease khai sinh để bù trừ khi `track` hỏng chắc chắn không đụng thứ S3 đã chạm; intent ghi có điều kiện + audit + `NOTIFY rollout_intent` trong một transaction; đọc theo hình §9 (`last_decision`/`metric_snapshot` qua cùng schema S3 ghi, dời sang `@udp/shared-types`). Một lỗi của chính bản thiết kế v4 được sửa: probe theo nhãn `ff` ở S1 TRƯỚC `track` không bao giờ thấy series (hook chỉ gắn nhãn cho flag đã track) — tách **probe hai pha** (§7.4): S1 kiểm workload, S3 kiểm nhãn trước bậc đầu, cả hai theo LƯU LƯỢNG. QA ba agent trên plan thêm: `idx_one_active_rollout_per_flag` (hai rollout cùng flag không tách được bằng metric và cùng PATCH một rule), dòng PENDING ở §7.6 (PAUSE→RESUME vượt cổng pha 2 và ramp từ 0), quyền theo đúng ma trận §2.2, `canaryPairOf` dùng chung S1/S3, `uniqueViolationIndexOf` cho P2002 của Prisma 7 (tên index ở `meta.driverAdapterError.cause.constraint.index`, không ở `meta.target`), `resourceId` trong Problem Details, package `@udp/test-support`.

**[v4.5] Luồng 4 ở Service 1 — quản lý flag qua Service 2, audit trong transaction của S2 (22/09/2026):** module `flag` của S1 (§3.1) kiểm sở hữu (project, flag, env), quyền theo env (§2.2) và xác nhận hai bước bằng gõ lại key (mã mới `CONFIRMATION_REQUIRED`, 428 — catalog 22 mã) rồi nhờ S2 ghi; thêm `GET …/envs/:envId/rules` để Portal gửi lại id rule (giữ `bucket_salt`, I1). Một lỗi của chính sơ đồ §8.4 được sửa: S1 ghi audit SAU khi S2 trả về là dual-write — nay S2 ghi trong transaction của thay đổi (**I40**), người làm/IP/UA qua header. QA ba agent trên plan thêm: `auditEntry` dạng cột vô hướng (`connect` của Prisma 7 đọc `users`, `udp_s2` bị 42501), `redact` giữ `Date` (không thì `current.updatedAt` của 409 tới Portal là `{}`), chỉ chuyển tiếp 404/409/422 (401 của S2 tới Portal là đăng xuất người dùng), đổi vòng đời/stickiness = MAINTAINER, race archive ↔ tạo rollout đóng hai phía (§6.7, §8.5), hạn chờ ghi 30 s > ngân sách transaction của S2, schema body dùng chung `@udp/shared-types/flag-api`, `bucket_salt` không rời S2 kể cả trong `current` của 409. QA ba agent trên CODE thêm: lối tắt "đã gắn nhãn" của `track` từng đứng trước chốt ACTIVE (rollout mới trên flag vừa lưu trữ vẫn được SUCCESS), xác nhận theo REQUEST thay vì theo trạng thái S1 đọc ngoài khoá (form cũ bật lại flag vừa bị kill-switch), máy trạng thái §6.7 được cưỡng chế, S1 trả view của chính nó sau khi ghi, 404 "không có route" không được chuyển tiếp, IPv6 kèm zone bị bỏ khỏi `INET`, `bucketSalt` thêm vào danh sách redact, và I40 có phép thử thật cho "cùng transaction" (bước hỏng SAU hàng audit).

**[v4.6] Đánh giá flag — lõi §6.5, Flag Evaluation Tester, OFREP (22/09/2026):** lõi thuần `evaluate` trong `@udp/flag-evaluator` — MỘT hàm cho SDK, OFREP và Tester (I26), không bao giờ ném (I33, fuzz). `evaluateAttributeCondition` — trước đó KHÔNG được đặc tả ở đâu — nay có bảng 14 toán tử, so chặt, vắng ⇒ false kể cả `neq`/`nin`, NFC hai phía, SemVer 2.0; mỗi toán tử đúng một kiểu `value`, cưỡng chế lúc ghi; regex qua phân tích ReDoS ở S2. Sửa ba lỗi của chính thiết kế: segment `all` rỗng khớp mọi người (`[].every`), ba hình `Segment.conditions` khác nhau ở §2.2/§6.5/§9 (chốt `{ all, userIds }` + CHECK), và DRAFT vẫn xuống SDK trái §6.7 (lọc; ghi lên flag DRAFT sinh delta `flagAbsent`). Migration `snapshot_format_v46` + script `rehash`. OFREP theo openapi chính thức (DEFAULT ⇒ STATIC, DISABLED không `value`, ETag theo cả context, lỗi đúng hình, CORS chỉ `/ofrep`, trần theo IP rồi (khoá, IP), parser 16 KB riêng, LRU kết quả). Số đo: **E7** đạt trên 1 000 000 userId qua đường đánh giá thật — χ² = 2,16 / 1,50 / 2,97 cho 10/90, 1/99, 20/30/50 (tới hạn α = 0,001: 10,83 / 10,83 / 13,82); số nền **E3** của lõi: p50 1–2,6 µs, p99 ≤ 6 µs trên lưới 1/10/100 flag × 1/10/50 rule. Lộ trình: #21 `@udp/openfeature-provider` (mở khoá C1 — E5, E14 — và E3, E4), #22 vòng đời + telemetry + CRUD segment/SDK key, #23 adapter, #24 portal, #25 CI. QA ba agent trên CODE thêm: chuẩn hoá NFC lúc dựng snapshot từng biến một regex ĐÃ qua phân tích thành backtracking hàm mũ (đo: 27 ký tự ⇒ 5,9 s) — nay pattern phải NFC lúc ghi và biên dịch nguyên văn; phân tích ReDoS chuyển sang worker với trần 20 pattern mỗi lần ghi (bản đồng bộ đứng được event loop của S2 cả chục phút); CHECK của segment kiểm cả kiểu phần tử và bọc `IS TRUE` (CHECK trả NULL là ĐẠT — bản đầu để lọt `{"all": []}`); cache kết quả OFREP có trần byte; `__proto__` bị chặn ở tên thuộc tính và key variant.

**[v4.7] `@udp/openfeature-provider` — C1 đi vào ứng dụng của khách (22/09/2026):** provider SERVER theo `@openfeature/server-sdk` 1.23 (§6.8): bootstrap `/sdk/config` rồi stream từ version ĐÃ ÁP; bootstrap hỏng ⇒ stream không con trỏ; RESYNC = stream không con trỏ, giữ tới khi áp được snapshot; 3 lần hỏng ⇒ polling revalidate (DEGRADED nội bộ); watchdog 2,5 × nhịp tim cho kết nối nửa mở; STALE theo lần xác nhận tươi cuối; 401 ⇒ ERROR mà vẫn phục vụ, tự hồi phục. Hàm áp delta chuyển vào `@udp/flag-evaluator` và Service 2 dùng lại (I15c bằng cấu trúc). Hook gắn nhãn `ff` do provider tự gắn; middleware ở subpath `/metrics` giữ store trong closure (bản §6.6 cũ `getStore()!` có thể làm sập app khách), ghi đúng một lần, 499 khi client huỷ, `UNMATCHED` cho route không khớp. Sửa một lỗi đếm của chính thiết kế: truy vấn phân tích không nhắm nhánh nào phải lọc `ff=""` (không lọc là đếm 1 + T lần) — và CHỈ ở đó: QA trên plan bắt được bản đầu đặt `ff=""` vào mọi matcher, làm probe pha 2 luôn rỗng và mọi rollout FLAG_LEVEL hết hạn. Tuỳ chọn: thêm `initTimeoutMs` (thay "N lần thử"), bỏ `anonymousFallback`, `reportStats` sang #23; `staleAfterSeconds` phải lớn hơn nhịp tim và chu kỳ polling. Hook OTel 1.0 đổi `TracingHook` ⇒ `SpanHook` (bản Python contrib chỉ có `TracingHook`). Kiểm: đơn vị với transport giả, tích hợp với Service 2 thật (I15c trên một stream không RESYNC, I26 qua provider, thu hồi khoá, I34 dừng rồi khởi động lại Service 2), hợp đồng nhãn giữa middleware và `@udp/metrics-provider`. Lộ trình: #22 sample-app + đo E3/E4/E5/E14 + đóng gói provider (job `sample-app` phải gắn `namespace`, `service_name` = `workloadName`), #23 vòng đời + telemetry + CRUD segment/SDK key, #24 adapter, #25 portal, #26 CI; provider Python sau #26. QA ba agent trên CODE (0/3/11/13, 0/5/12/9, 1/4/9/7) bắt được: timer init bị `unref` làm Node thoát giữa `await setProviderAndWait` khi Service 2 không tới được (ứng dụng khách không bao giờ khởi động — BLOCKER, nay có test tiến trình con); stream đóng êm nối lại tức thì bỏ qua `retry:` (đo 14 733 lần mở/300 ms); bộ đếm hỏng về 0 khi mới nhận header (proxy giữ byte ⇒ không bao giờ polling); `/sdk/config` không có hạn (treo tới 300 giây); histogram trùng tên thiếu nhãn `ff` bị dùng lại và mọi lần ghi bị nuốt; parser SSE O(n²) theo độ dài dòng (8 MiB: 8,2 giây CPU của app khách); READY phát trùng, STALE chồng lên ERROR; poll nhân đôi chuỗi; đổi segment không phát CONFIGURATION_CHANGED. Tất cả đã sửa kèm test hồi quy; `etagOf` chuyển vào `@udp/flag-evaluator`, test của S2 dùng fixture SDK key chung.

**[v4.8] Bệ đo và gói phát hành (22/09/2026):** `apps/sample-app` (ứng dụng khách mẫu: provider, nhãn `ff`, `/metrics`, chaos §13.4 với nhóm dò đo T3, tải vòng mở thay k6); provider đóng gói thành tarball cài được ngoài monorepo (esbuild, `.d.ts` sạch, chỗ tiêm test tách khỏi constructor công khai); Service 2 có `/metrics` với bộ đếm ADR-05 và bộ đếm E4 có định nghĩa; `@udp/experiments` + `docs/measurements` (kết quả kèm hash nguồn, đăng ký trước E5, sổ nợ kiểm chứng); seed thêm `checkout-v2` và rule phân phối baseline 0%; job Prometheus `sample-app` gắn `namespace`. Sửa phương pháp của chính thiết kế: E3 bỏ k6 cho đánh giá trong tiến trình; E4 đổi điểm đầu và thêm trục kích thước env; E14 công thức chính xác `(B + 3)`; E5 blast radius tỉ lệ `MTTD + MTTR` (không phải `MTTR × RPS`) và ngữ nghĩa chuỗi S3 ≠ Flagger. Đo thật: E3, E4 (dev-geometry), E14 phía app, I34 5 phút (hố đen + Service 2 chết). QA ba agent trên plan (2 BLOCKER ở đăng ký trước E5: T3 sai, thiếu tham số quyết định) và trên code (H3 sai về toán; hội tụ I34 đo quá dễ vì proxy đóng kết nối nửa mở; đối chứng âm không đo được) — đã sửa trước khi đo lại. Lộ trình: #23 vòng đời + telemetry + CRUD segment/SDK key, #24 adapter, #25 portal, #26 CI; E5 chạy thật khi có hạ tầng; provider Python sau #26.

**[v4.9] Vòng đời flag, telemetry `/sdk/stats`, CRUD segment và quản lý SDK key (23/09/2026):** cột `activated_at` do trigger `trg_flag_activated_at` đặt cho MỌI writer (không code nào ghi nó), nên tuổi của `UNUSED`/`SETTLED` đo từ lần kích hoạt gần nhất chứ không từ `created_at`; telemetry đi hết một vòng — provider đếm hai tầng không cấp phát, `POST /sdk/stats` at-most-once, Service 2 gộp theo replica rồi UPSERT theo lô 15 giây, rollup 6 giờ gộp hàng giờ cũ hơn 92 ngày thành hàng ngày; `GET …/flags/:flagId/stats` và `GET …/flags/stale` trả series theo ngày ĐỊA PHƯƠNG (`generate_series` trên `(bucket_hour AT TIME ZONE tz)::date`); archive có chốt `FLAG_RECENTLY_EVALUATED` (7 ngày) và archive hàng loạt xác nhận bằng gõ lại TÊN PROJECT; CRUD segment fan-out outbox sang MỌI environment với `segment`/`segmentAbsent`, trần 100 segment và 4 MiB `conditions` mỗi project đo bằng `octet_length(conditions::text)` dưới khoá environment, và gọi cùng phép phân tích ReDoS với đường ghi rule; SDK key sinh token và hash ở Service 1 (`udp_sk_`/`udp_ck_` + envSlug + 64 hex, plaintext hiện đúng một lần, KHÔNG nhận `Idempotency-Key`), Service 2 chỉ nhận hash, thu hồi ghi `sdkkey.revoked` và stream đóng NGAY qua outbox thay vì chờ vòng kiểm 5 giây; `core/batch-job.ts` thành lõi dùng chung cho dọn outbox và rollup stats. Sửa ba chỗ của chính bản thiết kế: `idx_sdkkey_lookup` partial không phục vụ được câu truy vấn của guard (guard phải thấy CẢ khoá đã thu hồi để trả về cùng một 401) nên bị bỏ; `telemetry/eval-stat.aggregator.ts` ở §3.2 chưa bao giờ tồn tại — chỗ đó thật ra là `modules/stats/`; và §2.2 nói segment chỉ fan-out tới environment có rule dùng nó, trong khi snapshot của MỌI environment đều chứa mọi segment. QA ba agent trên plan thêm: §7 của SPEC phải TỰ ĐỦ (không lấy bảng §10 của System Design làm nền, vì nó trái các quyết định về envSlug 20 ký tự, at-most-once, mốc `activated_at` và quyền PUT segment); hình payload outbox mới phải vào §2.2; mẫu quét bí mật bỏ sót tiền tố `udp_ck_` của khoá CLIENT; ma trận quyền §2.2 thiếu segment và `permanent`; và §16 phải GIỮ tính chất fail-open của vòng kiểm 5 giây thay vì xoá hẳn dòng cũ. Danh mục lỗi lên 24 mã (`FLAG_RECENTLY_EVALUATED`, `SEGMENT_IN_USE`). Lộ trình: #24 adapter, #25 portal, #26 CI; `E3-stats`, `stale-perf`, `segment-cap-perf` và E4 sau segment delta nằm ở sổ nợ `docs/measurements/kiem-chung-con-no.md`.

**Nguyên tắc bao trùm của v4:** không tuyên bố "đầu tiên" hay "chưa nền tảng nào". Mỗi đóng góp được phát biểu dưới dạng *khoảng trống cụ thể còn lại sau khi trừ đi công trình liên quan*, kèm phép đo chứng minh. Mọi yêu sách mạnh phải có **cơ chế cưỡng chế** đi kèm, không phải chỉ một phép đo.

**Bảy thay đổi kiến trúc:**

| # | Thay đổi | Thay cho gì ở v3 |
| - | -------- | ----------------- |
| 1 | **ADR-06 — kết nối control plane với cluster tenant.** Chế độ `direct` mặc định: bound SA token 1 giờ qua `TokenRequest`, Prometheus truy vấn qua API-server service proxy. **Ba** ServiceAccount có ClusterRole rời nhau (`udp-workload`, `udp-traffic`, `udp-tooling`) để API server cưỡng chế bất biến I25 | v3 không nói S1/S3 lấy quyền vào cluster bằng cách nào, và không nói làm sao gọi được Prometheus vốn chỉ resolve trong cluster. Thiếu điểm này thì §7 và §8 không triển khai được thật |
| 2 | **ADR-07 — giữ SDK cloud trực tiếp, cấu trúc thành `ResourceStep`** có `lookup / create / waitReady / delete`; sổ `ProvisionedResource` ghi **trước** mỗi lời gọi cloud; lease + fencing trên `ProvisioningJob`; **bỏ reaper tự viết** | v3 chọn SDK trực tiếp mà không biện minh, ghi sổ **sau** khi gọi (mất dấu nếu process chết giữa chừng), và chạy reaper riêng song song với heartbeat của pg-boss — hai reaper cạnh tranh tạo hai job cho một `ProvisioningJob` |
| 3 | **ADR-03 viết lại — CLIENT key dùng OFREP remote evaluation**, không rule nào rời server | v3 gửi rule "đã lược PII". Cách đó vừa rò (salt public nên hash bị dictionary attack, rule `SEGMENT` không được lược, delta SSE không được lược) vừa **sai kết quả**: bỏ một rule làm đổi rule nào khớp tiếp theo |
| 4 | **ADR-05 hoàn tất — con trỏ là `config_version` liên tục, bỏ `xid8`** | v3.2 dùng `xid8` + `pg_snapshot_xmin`. Cơ chế đó đúng về mặt PostgreSQL nhưng giải một bài toán không tồn tại ở đây, còn sai thứ tự so với version, và bị transaction dài chặn đường nhanh |
| 5 | **Capability model đủ ngữ nghĩa** — `anyOf`, `recommends`, capability `exclusive` (tự đối xứng, thay ma trận conflict N×N), `version` + semver constraint, bảng `CapabilityPreference`, và **`onDependencyChanged()` rebind consumer** khi provider đổi | v3 gom mọi optional thành một nhóm any-of, conflict một chiều theo `toolId`, không có version nên không phân biệt PromQL với DQL, và không có chỗ lưu lựa chọn provider nên worker restart là mất |
| 6 | **Telemetry của C1 làm lại từ gốc** — `AsyncLocalStorage` thay OTel baggage, hook chính thức `TracingHook`/`MetricsHook`, **một** nhãn `ff` mang giá trị ghép `"<flagKey>=<variant>"`, trần `trackedFlags ≤ 3` | Code của v3 **không chạy**: context và baggage của OTel bất biến nên middleware không thấy giá trị hook ghi vào. v3 còn có hai lược đồ nhãn mâu thuẫn nhau và không xét request đánh giá nhiều flag |
| 7 | **Reconciler tách nhịp phân tích khỏi dwell**, fence trước side effect, side effect mang `expectedVersion` (`If-Match` sang S2), rollback về `baseline_percentage` chứ không về 0, claim gồm cả `PAUSED` | v3 để dwell chặn trước `decide()` nên sau mỗi promote không có phép đo nào trong 5 phút, MTTD tối thiểu 10 phút — tự phá lập luận "rollback trong một vòng SSE" và làm E5 vô nghĩa. Session `PAUSED` không bao giờ được claim nên intent RESUME/ROLLBACK không chạy |

**Đóng góp C3 được phát biểu lại [v4]:** từ *"khung adapter đồng nhất cho hai trục"* — thứ mà chính tài liệu thừa nhận là engineering thông thường — thành **"ngữ nghĩa thất bại làm hợp đồng của adapter"**, dựa trên **ADR-08**: nguồn sự thật nằm bên ngoài (tag trên tài nguyên cloud, trạng thái thật trên cluster), sổ sách của UDP chỉ là gợi ý về thứ tự. Ranh giới với C2 trở nên sắc: **C2 trả lời "cái gì ghép được với cái gì", C3 trả lời "chuyện gì xảy ra khi nó hỏng giữa chừng"**. Kèm theo:

- **§4.5 mới** — máy trạng thái của `ResourceStep` với **bảng khôi phục cho mười điểm crash** (K1–K10), lược đồ tag như hợp đồng hạng nhất, và mục riêng về tài nguyên do Kubernetes sinh ra mà không state file nào biết
- **Hai phép đo đối chứng mới thay cho biện pháp validity mong manh:** **E15** (ma trận crash, đối chứng Terraform và Pulumi trên cùng 13 tài nguyên, đo tạo trùng, mồ côi theo USD/giờ, và có cần can thiệp tay không) và **E16** (ma trận drift, đối chứng Helm và Argo CD). E1 hạ xuống vai trò bổ trợ, nên đóng góp không còn phụ thuộc vào việc tuyển được người ngoài nhóm viết adapter
- **Bất biến I31 và I32**, bảng đối chiếu nhóm (c) ở §14.3, và bốn giới hạn mới ở §16
- **E5 được đặc tả lại** theo năm điểm: đăng ký giả thuyết trước, phân rã MTTD theo thành phần, đo blast radius, lưới ba loại lỗi, và một đối chứng âm

> **Một luận điểm chung cho cả ba đóng góp [v4]:** *hệ thống đúng nhờ trạng thái bền vững nằm ở nơi sự thật vốn đã ở đó, không nhờ một hiện vật điều phối mà ta phải tự duy trì.* C1 lấy tín hiệu từ observability của chính hạ tầng thay vì event gửi về vendor; C2 lấy thứ tự deploy từ khai báo trong chính adapter thay vì danh sách cứng trong orchestrator; C3 lấy trạng thái provisioning từ tag trên chính tài nguyên thay vì state file; ADR-05 lấy tính đúng đắn từ hàng trong bảng thay vì từ `NOTIFY`. Trước v4 đây là bốn quyết định rời rạc; nay là một luận điểm.

**Bốn thay đổi làm cho đóng góp đo được:**

- **C2 chuyển từ phép đo sang bảo đảm:** enum `DomainType` trong DDL thay bằng bảng tham chiếu `DomainCatalog` đồng bộ từ registry, nên thêm domain mới không cần migration; chỉ số "0 file ngoài thư mục adapter" đúng cho **cả tool lẫn domain** và được **CI cưỡng chế** bằng bất biến I28 (**[v4.12, Plan #64]** đúng cho tool; domain mới là 1 file — §5.3, đường rò thứ mười một). Registry tự phát hiện adapter bằng `readdir` + `import()` động, không phải `import.meta.glob` vốn là API của Vite
- **Trả đủ các tham chiếu treo:** bất biến **I22–I29** và phép đo **E14** trước đây được viện dẫn ở §1, §3, §5, §6, §7 nhưng không tồn tại trong §13 và §14
- **§14.3 tách làm hai bảng** và bỏ dòng "auto-rollback ở mức feature flag: chỉ UDP có". Sáu nền tảng đã làm điều đó; giữ nguyên là mời phản biện bác bằng một slide. Bảng mới hỏi đúng ba thuộc tính tạo nên khoảng trống của C1
- **Luồng 8.6 Day-2 mới:** `upgrade()` và `detectDrift()` được §5.2 định nghĩa từ v4 nhưng không luồng nào gọi, nên trên thực tế một domain sau khi ACTIVE là đóng băng vĩnh viễn

**Đợt gia cố cuối — biến bốn lời hứa thành bốn cơ chế [v4]:** theo đúng nước đi mà I28 đã dùng (chuyển chỉ số "0 file" từ một phép đo thành một cổng CI), bốn điểm yếu còn lại được xử lý cùng một cách:

| Từ | Thành |
| -- | ----- |
| Lập luận *"sổ của chúng tôi khác state file"* | Một mệnh đề **bác bỏ được** (xóa sạch sổ, hệ thống vẫn hội tụ), một hàm chạy được `rebuildLedgerFromCloud()`, và một ô **K10** trong bảng kết quả E15 |
| Cụm từ *"oracle độc lập"* của E8 | **Năm quy tắc**, trong đó ranh giới import được cưỡng chế bằng build (**I35**) và thứ tự commit kiểm được bằng `git log` |
| Mã lỗi rải rác ở §5.3, §9, §12 | **Danh mục 25 mã** ([v4.5] thêm `CONFIRMATION_REQUIRED`; [v4.9] thêm `FLAG_RECENTLY_EVALUATED`, `SEGMENT_IN_USE`; [v4.11] thêm `CLOUD_MISMATCH`) trong `@udp/shared-types` sinh ra type, khóa i18n và tài liệu; trường `fixableBy` điều khiển hành vi UI (**I36**, **I37**) |
| Một dòng cảnh báo về cache lẫn giữa environment | **Bảng 18 màn hình** có query key và quy tắc invalidate, kiểm bằng test (**I38**) |

Cùng đợt này bổ sung **§6.8** (`@udp/openfeature-provider` — package mang C1 vào ứng dụng của khách, trước đó chỉ tồn tại dưới dạng `import` trong code mẫu), **§4.6** (`ClusterAccess` — đường duy nhất chạm cluster tenant, trước đó chỉ có một dòng phác trong cây thư mục §3.1), và **bộ contract test thứ hai dành riêng cho Cloud Adapter** (bộ cũ hoàn toàn mang hình dạng Domain Adapter, trong khi C3 tuyên bố chính hợp đồng của Cloud Adapter). Tổng cuối: **44 bất biến** (thêm I39 — ORPHAN_RULE cưỡng chế ở tầng database; [v4.5] I40 — audit cùng transaction với thay đổi), 16 phép đo, 8 ADR.

**Lan xuống toàn bộ tài liệu:** §8 viết lại 5 luồng và thêm luồng thứ 6 · §9 bổ sung endpoint `/internal/clusters/:id/token`, `track`/`untrack`, nhóm day-2, catalog, cùng quy ước `Idempotency-Key` và lỗi RFC 9457 · §10 thêm §10.13 với 12 màn hình mới và sửa rule builder theo mô hình `serve` · §11 viết lại toàn bộ telemetry template và sửa lỗi ký HMAC sai chuỗi byte trong pipeline mẫu · §12 thêm T11 (SSRF), T12 (endpoint nội bộ), T13 (token cluster) và bảng RBAC ba ServiceAccount · §13 thêm test hợp đồng cho day-2 và hai base class · §16 gỡ ba giới hạn đã hết hiệu lực và thêm bảy giới hạn thật của v4.

---

_UDP Technical Design Document v3.2_

_Thay đổi so với v3.1 — hoàn thiện ADR-05 thành **mô hình ba tầng có tự kiểm**:_
_(1) `config_version` được nâng lên vai trò **con trỏ đọc** (v4 nói rõ: nó là số đếm, `config_hash` mới là checksum nội dung) — replica áp delta xong phải tính ra đúng con số này, lệch thì tự vứt cache và lấy snapshot; nhờ đó tầng delta **không thể làm hỏng trạng thái**, chỉ có thể chậm ·_
_(2) con trỏ đọc chuyển từ `BIGSERIAL` sang **`xid8` + `pg_snapshot_xmin`**, loại bỏ triệt để bẫy thứ tự commit thay vì giảm thiểu bằng safety lag ·_
_(3) bổ sung bảng quy tắc rơi tầng, ngắt mạch sau 3 lần fallback, cache snapshot chống bão, jitter, và quy tắc thứ tự khóa chống deadlock ·_
_(4) thêm `CHANGEFEED_MODE` để đo đối chứng hai chế độ ở E4 ·_
_(5) bất biến I15 tách thành I15a/I15b/I15c, thêm I19–I21; ghi nhận thêm 4 nhược điểm mới ở bảng ADR-05._

---

_UDP Technical Design Document v3.1_

_Thay đổi so với v3.0 — **ADR-05: đúng nhờ trạng thái bền vững, nhanh nhờ tín hiệu**._
_Gỡ bỏ phụ thuộc cứng vào hai tính năng đặc thù của PostgreSQL vốn ngừng hoạt động sau connection pooler ở chế độ transaction:_
_(a) `pg_advisory_lock` → **lease** với `FOR UPDATE SKIP LOCKED`, thêm cột `claimed_by` / `claimed_until` vào `RolloutSession` ·_
_(b) `LISTEN/NOTIFY` mang dữ liệu → **outbox `ConfigChangeLog`** + poll theo con trỏ, `NOTIFY` hạ xuống vai trò bộ tăng tốc tùy chọn ·_
_(c) giữ **pg-boss** nhưng bổ sung bốn điều kiện bắt buộc vào ADR-02, trong đó quan trọng nhất là thời hạn thực thi phải dài hơn thời gian provisioning để tránh giao lại job đang chạy và tạo cluster trùng._
_Bổ sung bất biến I15–I18 (§13.3), mục §15.3 về ràng buộc nhà cung cấp, và năm giới hạn mới được ghi nhận ở §16._

---

_UDP Technical Design Document v3.0_

_Thay đổi so với v2.0 — vá 15 lỗ hổng thiết kế đã rà soát:_
_**B1** SDK key thay cho projectId trần, tách SERVER/CLIENT key ·_
_**B2** Environment là công dân hạng nhất (Environment, FlagEnvConfig) ·_
_**B3** ADR-01 giải quyết xung đột control loop giữa Service 3 và Flagger/Argo Rollouts ·_
_**B4** ADR-02 job bền vững qua restart với pg-boss, ProvisioningJob, sổ tài nguyên và compensation ·_
_**B5** Advisory lock + optimistic lock + cơ chế intent chống chạy trùng reconciler ·_
_**B6** OpenFeature Telemetry Hook — nền tảng cho auto-rollback ở mức feature flag (C1) ·_
_**B7** Tuân thủ ResolutionDetails, thêm FlagVariant ·_
_**B8** Sửa consistent hashing: người dùng ẩn danh, stickiness cấu hình được, salt theo rule, 100 000 bucket, MurmurHash3 ·_
_**B9** SSE tin cậy: LISTEN/NOTIFY fan-out, config_version, Last-Event-ID, heartbeat, polling fallback ·_
_**B10** MetricsProvider trừu tượng hóa nguồn metrics, PromQL theo OTel semconv, hasData không đồng nghĩa không lỗi ·_
_**B11** Capability model provides/requires/conflicts + validator + topological sort (C2) ·_
_**B12** ProjectMember, ma trận quyền, AuditLog ·_
_**B13** Envelope encryption, KEK rotation, preflight permissions ·_
_**B14** Bốn lớp bảo vệ chi phí: quota, ước tính, TTL, sổ tài nguyên ·_
_**B15** Đổi tên ATTRIBUTE_SPLIT, phát hiện stale flag, verify webhook theo adapter, làm rõ quyền ghi từng bảng._

_Bổ sung mới: §12 Bảo mật và Multi-tenancy · §13 Testing Strategy · §14 Kế hoạch đánh giá thực nghiệm · §15 Chiến lược hạ tầng và chi phí._

**[v4.10] Adapter framework — hai trục pluggable đi vào mã sản phẩm (24/09/2026):** `@udp/adapter-core` giữ hợp đồng của cả hai trục: `CloudAdapter` (**10** phương thức), `DomainAdapter` (**7** phương thức + **6** thuộc tính), `ClusterAccess`, `Ledger`/`Fence`, và hai bộ hợp đồng dưới dạng **dữ liệu** (`CLOUD_CONTRACT_CHECKS` với lưới K1..K10 nằm TRONG nó, `DOMAIN_CONTRACT_CHECKS` 42 phép) xuất qua subpath `./contract` nên không phụ thuộc test runner. `CloudAdapterRunner` dùng chung cho mọi cloud (ADR-07); `PrismaLedger` cưỡng chế máy trạng thái bằng **một** `UPDATE ... WHERE status IN (allowedSourcesOf(to))` và không ở đâu khác; lease + fencing trên `ProvisioningJob` (ADR-02); teardown có thứ tự chín bậc ở mã sản phẩm; bảo vệ chi phí của §4.4 (quota trước mọi lời gọi cloud, `estimateCost` bắt buộc ba mục, TTL, orphan-scan). Trục Domain: resolver capability bảy bước với oracle độc lập **viết trước** (E8), `capability-binding.repository` + rebind cho MỌI environment, registry hai tầng tự phát hiện adapter, và hai lớp nền (`HelmBasedAdapter`, `SaaSAdapter`) giữ **vòng đời** còn adapter khai **dữ liệu** — bốn adapter (`prometheus-grafana`, `datadog`, cộng hai adapter tối thiểu của hai họ) đi qua đúng 42 phép với **0 lần nới lỏng** (`docs/E1-relaxations.json`). Day-2 của §8.6 có cả hai nhánh: `DRIFT_SCAN` **phát hiện mà không bao giờ tự sửa** — chiều (c) của I32 được cưỡng chế **ba tầng** (kiểu: `detectDrift` nhận `ReadOnlyAdapterContext`; lúc chạy: `readOnlyContext` dựng một client MỚI chỉ có `read`; đếm: bộ hợp đồng trao bối cảnh đầy đủ rồi đếm verb ghi, vì phương thức trong TypeScript là **song biến** nên tầng kiểu một mình không đủ), lưới **năm** sửa đổi của E16 mỗi loại một ô cộng một ô âm, và một phép kiểm trên database thật khẳng định sau **ba chu kỳ** chỉ `last_error` + `updated_at` đổi; nâng cấp chạy lại validator TRƯỚC khi chạm cluster, thất bại thì hạ về bản cũ (và `ROLLBACK_FAILED` là một trạng thái riêng vì nó phải kêu to), `adapter_version` đổi **cùng transaction** với rebind. **Hai mươi ba mục sửa thiết kế (D-1..D-20 cộng D-30, D-31, D-32)**, trong đó bốn mục là lỗi của chính bản v4 do **test** tìm ra chứ không do đọc lại: D-30 (máy trạng thái không có cạnh quay lại `CREATING`, nên K7 không thể tạo lại một tài nguyên vừa bị xoá tay), D-18 (`deploy()` với `configure()` không có ranh giới, làm mọi adapter họ SaaS đỏ ở phép đầu tiên), và **hai lời khai không có hiệu lực**: §4.6 nói tách verb đọc khỏi verb ghi để "hàm quét drift nhận `ReadOnlyKubernetesClient`" trong khi `detectDrift` vẫn nhận bối cảnh đầy đủ, và I35 nói dependency-cruiser cưỡng chế trong khi gói đó không có trong kho (nay là một phép kiểm của `design-lint` đọc mã nguồn). C2 từ đây báo cáo **hai con số** chứ không một: thêm một **tool** vào domain đã có = **0** file ngoài thư mục adapter; thêm một **domain** cần capability **chưa có** = **1** file (union `CapabilityId`) — đường rò thứ **mười**, ghi thẳng vào bảng §5.3 cạnh đường rò thứ **chín** (`include` của vitest làm contract test đặt trong thư mục adapter không bao giờ chạy, và vitest không báo gì cả). Kiểm chứng: lưới K1..K10 ở **hai tầng** (tầng một trong tiến trình; tầng hai giết tiến trình con thật, với `PrismaLedger` và lease), differential test cho resolver với oracle viết trước, phép kiểm **tính chất theo hoán vị** — nó tìm ra lỗi "báo lỗi phụ thuộc thứ tự người dùng bật tool" mà 2000 mẫu differential không tìm ra, vì oracle viết từ cùng bản tài liệu nên nó sai giống hệt — và đột biến chạy tay có ghi bằng chứng cho từng chặng. Chưa làm, mỗi mục có mã sổ nợ **và** điều kiện chạy được (`docs/measurements/kiem-chung-con-no.md`, **28 mục**, mỗi mục sáu trường, đối chiếu ba nơi bằng một phép kiểm): SDK cloud thật và emulator AWS (Moto) cho lưới K, cluster thật cho `ClusterAccess`/I25/I24, đối chứng Terraform–Pulumi (E15) và Helm–Argo CD (E16), lịch biểu `pg-boss` cho `DRIFT_SCAN`, hai route Day-2, và federation của credential. Thiếu Docker loại bỏ **phép đo**, không loại bỏ một luật, một ô hay một phương thức nào.
