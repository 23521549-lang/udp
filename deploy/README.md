# deploy — hạ tầng của UDP, chi phí thực tế 0

Hai nơi chạy, CÙNG base Kustomize (`k8s/base`), khác nhau ở overlay:

| Nơi chạy                        | Dùng để                                  | Overlay             | Plan     |
| ------------------------------- | ---------------------------------------- | ------------------- | -------- |
| Cụm `kind` (máy dev, runner CI) | Phát triển, E2E rút gọn và E9 ở CI       | `k8s/overlays/kind` | #49, #50 |
| Máy ảo Azure B2s_v2             | UDP công khai qua Internet, CD từ GitHub | `k8s/overlays/vm`   | #52      |

kind không registry nào; máy ảo kéo image từ GHCR (package public sau bước đổi một lần ở §2 bước 8, miễn phí).

## 1. Cụm kind

```bash
pnpm deploy:up     # dựng cụm kind "udp", build + nạp image, sinh Secret, migrate + seed, chờ sẵn sàng
pnpm deploy:down   # huỷ cụm (cùng dữ liệu PostgreSQL)
```

Cần Docker đang chạy (≥ 4 GiB RAM cho Docker), `kind` và `kubectl` trên PATH. Sau khi dựng:

| Thành phần             | Truy cập                                                                          |
| ---------------------- | --------------------------------------------------------------------------------- |
| Portal                 | http://localhost:8080 — tài khoản seed `dev@udp.local` / `udp12345678`            |
| Service 2 (SDK, OFREP) | http://localhost:3002 — SERVER key seed `udp_sk_dev_0000000000000000000000000000` |
| Prometheus             | `kubectl --context kind-udp -n udp port-forward svc/prometheus 9090:9090`         |

Mọi lệnh kubectl ghim context `kind-udp`: context hiện tại của máy có thể là một cụm cloud thật.

## 2. Máy ảo Azure B2s_v2_v2

UDP chạy công khai trên một máy ảo Azure B2s_v2_v2 (x86, 2 vCPU / 4 GB) với k3s một node: Traefik có sẵn của k3s +
cert-manager (Let's Encrypt), PostgreSQL trong cụm, sao lưu hằng ngày sang Azure Blob. Image build trên runner
GitHub, đẩy GHCR, máy kéo theo digest; GHCR không tới được thì máy build tại chỗ. Push lên `main` mà CI xanh
thì workflow `Deploy` tự phát hành. Thiết kế: `docs/plans/plan52-spec.md`, D-P41.

Nền tảng trước là Oracle Cloud Always Free; đổi sang Azure 06/12/2026 vì máy A1 canh suất nhiều tháng không
lấy được (sổ nợ `vm-azure-real`). Chi phí thực tế 0 nằm trong tín dụng tặng của tài khoản: đặt budget alert
và xóa resource group khi đo xong thì không có hóa đơn thật.

### 2.1 Dựng lần đầu — Azure Cloud Shell

Hạ tầng dựng bằng script trong repo, không bấm tay từng bước:

1. **Dựng hạ tầng:** mở Cloud Shell (bash), clone repo rồi chạy script — nó đăng ký provider, kiểm SKU
   trống restriction, sinh khóa SSH (tệp 0600, không in khóa riêng), tạo resource group + IP tĩnh có nhãn
   DNS + máy Ubuntu 24.04 + NSG 80/443 + auto-shutdown 21:00 UTC (sau giờ sao lưu 19:30 UTC — đặt sớm hơn
   là bản sao lưu đêm không chạy), storage + container + SAS chỉ tạo/ghi, budget alert, và in bốn lệnh
   `gh secret set` cho bước 3:

   ```bash
   git clone https://github.com/23521549-lang/udp.git && cd udp
   bash deploy/azure/provision.sh
   ```

   Mặc định vùng `eastasia`, size `Standard_B2s_v2`: B2s gốc bị NotAvailableForSubscription ở
   southeastasia/centralindia/japaneast trên subscription Azure for Students, B2s_v2 trống restriction ở
   eastasia (kiểm bằng `az vm list-skus` 06/12/2026). Đổi bằng `--location`/`--size`; script tự dừng rõ
   ràng nếu SKU không dùng được. Chạy lại được: tài nguyên đã có thì giữ nguyên. SAS là **user delegation**
   (role Storage Blob Data Contributor) nên sống tối đa 7 ngày — script cấp 6 ngày; gia hạn bằng cách
   chạy lại script rồi cập nhật `vm.env` (xem §2.2). URL SAS (bí mật) nằm ở
   `~/.udp-azure/provision-outputs.env`, không in ra log.

2. **Tên miền:** dùng thẳng FQDN script in ra (`udp-vm-<…>.eastasia.cloudapp.azure.com`) làm
   `UDP_PUBLIC_HOST`, hoặc tạo `<tên>.duckdns.org` trỏ về IP của máy. Không dùng sslip.io/nip.io: hạn mức
   Let's Encrypt của chúng dùng chung cả thế giới và thường cạn.
3. **GitHub:** Settings → Environments → New environment `vm`, rồi chạy bốn lệnh `gh secret set` mà script
   in ở cuối (host, user, known_hosts, khóa SSH nạp từ tệp).
4. **Dựng máy:** từ Cloud Shell `ssh -i ~/.ssh/udp_vm azureuser@<IP>`, rồi:

   ```bash
   git clone https://github.com/23521549-lang/udp.git && bash udp/deploy/vm/bootstrap.sh
   nano ~/udp/vm.env    # UDP_PUBLIC_HOST, ACME_EMAIL, UDP_BACKUP_KIND=azure-sas, UDP_BACKUP_UPLOAD_URL (từ provision-outputs.env); nên thử TLS_ISSUER=letsencrypt-staging trước
   ```

5. **Phát hành hai pha (chỉ lần đầu):** Actions → Deploy → Run workflow (nhánh `main`). Lượt này build và
   đẩy năm package `udp-*` lên GHCR — package mới mặc định **private** (nhãn nguồn chỉ nối package với
   repo, không làm nó public), nên máy kéo ẩn danh nhận 401 và phát hành rơi xuống build tại chỗ: chậm
   nhưng bản đầu vẫn lên. Sau đó vào GitHub → Packages, đổi cả năm package sang **public** (Package
   settings → Change visibility), rồi chạy Deploy lại: từ lượt này máy kéo theo digest. Kiểm bằng
   `kubectl -n udp get pods -o jsonpath='{.items[*].status.containerStatuses[0].imageID}'` — imageID
   mang `ghcr.io/...@sha256:...`. Xong thì mở `https://<host>`, đăng ký tài khoản đầu tiên.
   Staging xanh rồi thì đổi `TLS_ISSUER=letsencrypt` và chạy lại.
6. **Giữ KEK:** trên máy ảo chạy lệnh dưới, chép kết quả vào trình quản lý mật khẩu. Bản sao lưu KHÔNG mang
   nó (§4.3) — mất KEK là mất mọi credential BYOC đã mã hoá.

   ```bash
   kubectl --kubeconfig ~/.kube/udp-vm.yaml --context udp-vm -n udp get secret udp-secrets \
     -o jsonpath='{.data.UDP_KEK_V1}' | base64 -d; echo
   ```

### 2.2 Vận hành

- **Mỗi lần phát hành:** runner build image, đẩy GHCR với tag là 12 ký tự đầu của commit, gửi tệp digest
  qua SSH; máy kéo image theo digest vào containerd của k3s rồi áp bản phát hành. GHCR không tới được thì
  máy tự chuyển sang build tại chỗ (log ghi rõ) — chậm hơn nhưng không kẹt. Secret chỉ được bổ sung khoá
  mới, không bao giờ ghi đè. Quay về nhanh: `kubectl … rollout undo deployment/<service>` (image cũ còn
  trong k3s); quay về hẳn một commit: Run workflow `Deploy` trên tag hay nhánh của commit đó.
- **Khi có gì đỏ:** `pnpm --filter @udp/deploy diagnose --target vm` (pod, sự kiện, log, Ingress, chứng chỉ,
  thử thách ACME, Traefik, cert-manager, job sao lưu).
- **Khôi phục:** tải một `udp-<thứ>.dump` từ container (SAS của máy chỉ ghi — tải bằng tài khoản Azure của
  người vận hành, ví dụ `az storage blob download`), chép lên máy, rồi
  `pnpm --filter @udp/deploy vm-restore <tệp>` trong thư mục repo — khôi phục vào database mới rồi đổi tên
  hoán vị; bản trước đó ở lại dưới tên `udp_before_restore`.
- **Dựng lại trên máy MỚI:** làm lại 2.1, nhưng trước lần phát hành đầu đặt `UDP_KEK_V1` (và tuỳ chọn
  `UDP_OIDC_SIGNING_KEY`) cũ vào `~/udp/vm.env`, rồi phát hành và khôi phục bản dump.
- **Gia hạn SAS sao lưu:** SAS user delegation sống 6 ngày. Trước khi hết hạn: chạy lại
  `bash deploy/azure/provision.sh` trong Cloud Shell, chép `UDP_BACKUP_UPLOAD_URL` mới từ
  `~/.udp-azure/provision-outputs.env` vào `~/udp/vm.env` trên máy, rồi chạy workflow `Deploy` (bản phát
  hành áp secret mới). Quên gia hạn thì job sao lưu đỏ — `diagnose --target vm` chỉ ra.
- **Chi phí và tháo máy:** B2s_v2 là burstable — theo dõi CPU credits trong Azure Monitor; credits cạn thì
  máy ì nhưng không chết. Đo xong: `bash deploy/azure/teardown.sh --yes` xóa resource group (máy, đĩa, IP,
  storage) trong một lệnh; kiểm Credits remaining để báo chi phí tín dụng đã dùng.

## 3. Cấu trúc

- `docker/service.Dockerfile` — một Dockerfile cho S1, S2, S3 và sample-app (`--build-arg PKG`, `DIR`);
  service chạy mã nguồn bằng `tsx`, đúng đường mà dev và bộ test chạy.
  Image đặt sẵn `NODE_ENV=production`, nên service CHỈ khởi động trong cụm (Plan #67): production đòi
  `INTERNAL_AUTH_MODE=token-review`, và bên nhận `/internal/*` cần API server của cụm để gọi `TokenReview`. Chạy
  image ngoài cụm (`docker run`) thì đặt `NODE_ENV` khác production.
- `docker/portal.Dockerfile` + `nginx.conf` — Portal tĩnh, proxy `/api` sang Service 1, nginx không root.
- `docker/migrate.Dockerfile` — job `udp-migrate`: migration, LOGIN + mật khẩu cho `udp_s1…3`, seed.
- `k8s/base` — PostgreSQL 16, Prometheus (khám phá pod, nhãn `namespace` từ pod), S1/S2/S3, Portal, job;
  `internal-identity.yaml` (Plan #67) - ServiceAccount của bên gọi `/internal`, quyền `TokenReview`, và
  ValidatingAdmissionPolicy `udp-internal-identity` khoá chúng.
- `k8s/overlays/kind` — tag `local`, NodePort 8080/3002, seed, sample-app trong namespace env dev của seed.
- `k8s/overlays/vm` — Ingress HTTPS với đúng bề mặt công khai (`/`, `/sdk`, `/ofrep`, `/oidc`,
  `/webhooks/flagger`) và Ingress HTTP chỉ chuyển hướng, Traefik giữ IP khách, hop proxy theo service, PVC
  20 GiB, CronJob sao lưu; không seed, không sample-app. Host, email và tag là giá trị giữ chỗ.
- `k8s/components/letsencrypt`, `k8s/components/self-signed-tls` — ClusterIssuer; bản phát hành kèm đúng một.
- `kind/cluster.yaml` — một node, hai cổng ra máy.
- `src/install.ts` — các bước cài dùng chung (kubectl ghim, build image cho kind và đường dự phòng của máy
  ảo, Secret chỉ bổ sung, áp + migrate + chờ).
- `src/cluster.ts` (kind) và `src/vm.ts` (máy ảo: schema `vm.env`, bộ image, digest GHCR, bí mật,
  `releaseKustomization`); `src/up.ts`, `src/down.ts`, `src/vm-up.ts`, `src/build-images.ts` (build + đẩy
  GHCR trên runner), `src/vm-restore.ts`, `src/diagnose.ts`.
- `azure/` — `provision.sh` (dựng hạ tầng Azure: máy, mạng, storage, SAS, budget; chạy lại được),
  `teardown.sh` (xóa resource group), `lib.sh` (logic thuần có test).
- `vm/` — `bootstrap.sh` (dựng máy một lần), `release.sh` (một bản phát hành, chạy trên máy), `ship.sh` (gửi
  commit qua SSH, chạy trên runner), `ci-settings.sh` (máy diễn tập của CI), `versions.env` (k3s,
  cert-manager, Node ghim), `vm.env.example`.
- `e2e/` — E2E rút gọn trên cụm kind (Plan #50); `e2e-vm/` — E2E qua HTTPS trên máy diễn tập của CI (Plan #52).

Secret `udp-secrets` sinh trên chính nơi chạy (tệp tạm 0600, không qua dòng lệnh), không bao giờ nằm trong repo;
`.dockerignore` loại mọi `.env*` khỏi image; `~/udp/vm.env` chỉ nằm trên máy ảo.

## 4. Kiểm

`pnpm --filter @udp/deploy test`: overlay kind và bản phát hành của máy ảo dựng bằng `kubectl kustomize` THẬT,
cấu hình từng service qua CHÍNH schema env, image đúng tập build, cổng, probe, không container nào chạy root,
route công khai/nội bộ, TLS, sao lưu; kế hoạch bổ sung Secret; cú pháp và phiên bản ghim của script máy ảo;
nối dây của CI và `Deploy` (`tests/ci-workflow.test.ts`).

Trên một cụm đang chạy:

```bash
pnpm --filter @udp/deploy e2e          # kind: Portal, API qua proxy, khoá CLIENT, OFREP, lan truyền SSE, Prometheus
pnpm --filter @udp/experiments e9      # E9: CPU/RAM khi rỗi và khi 1 000 SDK nối SSE (~8 phút)
pnpm --filter @udp/deploy e2e:vm       # CHỈ máy diễn tập của CI: nó đăng ký người dùng và khôi phục database
pnpm --filter @udp/deploy diagnose     # khi có gì đỏ (thêm --target vm cho máy ảo)
```

CI chạy chúng ở job `kind` (E9 chỉ ở làn đêm và khi chạy tay) và job `vm` (bootstrap → build GHCR → release →
E2E qua HTTPS). Phần runner không thay được máy Azure thật: sổ nợ `vm-azure-real`.
