# deploy — hạ tầng của UDP, chi phí thực tế 0

Hai nơi chạy, CÙNG base Kustomize (`k8s/base`), khác nhau ở overlay:

| Nơi chạy                        | Dùng để                                  | Overlay             | Plan     |
| ------------------------------- | ---------------------------------------- | ------------------- | -------- |
| Cụm `kind` (máy dev, runner CI) | Phát triển, E2E rút gọn và E9 ở CI       | `k8s/overlays/kind` | #49, #50 |
| Máy ảo Azure B2s                | UDP công khai qua Internet, CD từ GitHub | `k8s/overlays/vm`   | #52      |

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

## 2. Máy ảo Azure B2s

UDP chạy công khai trên một máy ảo Azure B2s (x86, 2 vCPU / 4 GB) với k3s một node: Traefik có sẵn của k3s +
cert-manager (Let's Encrypt), PostgreSQL trong cụm, sao lưu hằng ngày sang Azure Blob. Image build trên runner
GitHub, đẩy GHCR, máy kéo theo digest; GHCR không tới được thì máy build tại chỗ. Push lên `main` mà CI xanh
thì workflow `Deploy` tự phát hành. Thiết kế: `docs/plans/plan52-spec.md`, D-P41.

Nền tảng trước là Oracle Cloud Always Free; đổi sang Azure 06/12/2026 vì máy A1 canh suất nhiều tháng không
lấy được (sổ nợ `vm-azure-real`). Chi phí thực tế 0 nằm trong tín dụng tặng của tài khoản: đặt budget alert
và xóa resource group khi đo xong thì không có hóa đơn thật.

### 2.1 Dựng lần đầu — Azure Cloud Shell

1. **Cảnh báo ngân sách:** Azure Portal → Cost Management → Budgets → tạo ngân sách 100 USD, alert ở 50 và
   80 USD. Bật thêm auto-shutdown cho máy (bước 3) trong thời gian đo không cần chạy 24/7.
2. **Khoá SSH:** mở Cloud Shell (bash), chạy `ssh-keygen -t ed25519 -f ~/.ssh/udp_vm -N ""`.
3. **Máy ảo + mạng + đĩa:**

   ```bash
   az group create --name udp-vm-rg --location southeastasia
   az vm create --resource-group udp-vm-rg --name udp-vm \
     --image Canonical:ubuntu-24_04-lts:server:latest --size Standard_B2s \
     --admin-username azureuser --ssh-key-values ~/.ssh/udp_vm.pub \
     --os-disk-size-gb 64 --storage-sku StandardSSD_LRS \
     --public-ip-sku Standard --public-ip-address-allocation Static
   az vm open-port --resource-group udp-vm-rg --name udp-vm --port 80 --priority 1001
   az vm open-port --resource-group udp-vm-rg --name udp-vm --port 443 --priority 1002
   az vm auto-shutdown --resource-group udp-vm-rg --name udp-vm --time 2100
   az vm show --resource-group udp-vm-rg --name udp-vm --show-details --query publicIps -o tsv
   ```

   NSG mặc định của `az vm create` đã mở 22 cho SSH; hai lệnh `open-port` mở 80/443 cho Let's Encrypt và
   HTTPS. IP tĩnh để DuckDNS và secret không đổi khi máy khởi động lại. Auto-shutdown 21:00 UTC là **sau**
   giờ sao lưu tự động 19:30 UTC (§4.3) — đặt sớm hơn là bản sao lưu đêm không chạy; máy tắt ban đêm thì
   dịch vụ cũng tắt, trong thời gian đo không cần chạy 24/7 mới bật.

4. **Tên miền:** đăng nhập duckdns.org, tạo `<tên>.duckdns.org` trỏ về IP ở bước 3. Không dùng
   sslip.io/nip.io: hạn mức Let's Encrypt của chúng dùng chung cả thế giới và thường cạn.
5. **Sao lưu Azure Blob:** tạo storage account (tên duy nhất toàn cầu, chữ thường), container `udp-backup`,
   rồi SAS **chỉ tạo + ghi** (`cw` — không đọc, không xóa, không liệt kê), chỉ HTTPS, hạn xa:

   ```bash
   az storage account create --name udpbackup$RANDOM --resource-group udp-vm-rg --sku Standard_LRS
   az storage container create --name udp-backup --account-name <tên storage account> --auth-mode login
   az storage container generate-sas --name udp-backup --account-name <tên storage account> \
     --permissions cw --https-only --expiry 2027-12-31T00:00Z -o tsv
   ```

   URL sao lưu là `https://<tên storage account>.blob.core.windows.net/udp-backup?<SAS vừa sinh>` (SAS ký
   bằng khoá storage account — không thêm `--auth-mode login` cho `generate-sas`, dạng đó là user
   delegation SAS tối đa 7 ngày).

6. **Dựng máy:** từ Cloud Shell `ssh -i ~/.ssh/udp_vm azureuser@<IP>`, rồi:

   ```bash
   git clone https://github.com/23521549-lang/udp.git && bash udp/deploy/vm/bootstrap.sh
   nano ~/udp/vm.env    # UDP_PUBLIC_HOST, ACME_EMAIL, UDP_BACKUP_KIND=azure-sas, UDP_BACKUP_UPLOAD_URL; nên thử TLS_ISSUER=letsencrypt-staging trước
   echo "<IP> $(cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)"   # dòng known_hosts cho bước 7
   ```

7. **GitHub:** Settings → Environments → New environment `vm`, bốn secret:

   | Secret               | Giá trị                                             |
   | -------------------- | --------------------------------------------------- |
   | `UDP_VM_HOST`        | IP công khai của máy (cùng IP với dòng known_hosts) |
   | `UDP_VM_USER`        | `azureuser`                                         |
   | `UDP_VM_SSH_KEY`     | nội dung `~/.ssh/udp_vm` trong Cloud Shell          |
   | `UDP_VM_KNOWN_HOSTS` | dòng in ra ở bước 6                                 |

8. **Phát hành hai pha (chỉ lần đầu):** Actions → Deploy → Run workflow (nhánh `main`). Lượt này build và
   đẩy năm package `udp-*` lên GHCR — package mới mặc định **private** (nhãn nguồn chỉ nối package với
   repo, không làm nó public), nên máy kéo ẩn danh nhận 401 và phát hành rơi xuống build tại chỗ: chậm
   nhưng bản đầu vẫn lên. Sau đó vào GitHub → Packages, đổi cả năm package sang **public** (Package
   settings → Change visibility), rồi chạy Deploy lại: từ lượt này máy kéo theo digest. Kiểm bằng
   `kubectl -n udp get pods -o jsonpath='{.items[*].status.containerStatuses[0].imageID}'` — imageID
   mang `ghcr.io/...@sha256:...`. Xong thì mở `https://<tên>.duckdns.org`, đăng ký tài khoản đầu tiên.
   Staging xanh rồi thì đổi `TLS_ISSUER=letsencrypt` và chạy lại.
9. **Giữ KEK:** trên máy ảo chạy lệnh dưới, chép kết quả vào trình quản lý mật khẩu. Bản sao lưu KHÔNG mang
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
- **Chi phí và tháo máy:** B2s là burstable — theo dõi CPU credits trong Azure Monitor; credits cạn thì máy
  ì nhưng không chết. Đo xong: `az group delete --name udp-vm-rg` xóa máy, đĩa, IP và storage trong một
  lệnh; kiểm Credits remaining để báo chi phí tín dụng đã dùng.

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
