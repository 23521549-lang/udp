# envtest — API server Kubernetes thật ở máy dev (Plan #68)

`kube-apiserver` + etcd của envtest (`setup-envtest`), cho `pnpm --filter @udp/core-backend test:real`
chạy trên API server thật mà **không cần Docker**. Phiên bản mặc định theo node image của kind trong CI
(in ở bước `test:real` của job `kind`).

## Dựng

```sh
bash deploy/envtest/up.sh [phiên-bản, mặc định 1.35.x]
set -a; . "$UDP_ENVTEST_DIR/real.env"; set +a
pnpm --filter @udp/core-backend test:real
```

Dừng: `bash deploy/envtest/up.sh stop`.

## Những gì script làm

- RBAC bật (`--authorization-mode=RBAC`) — mặc định của binary là `AlwaysAllow`, một bộ
  test RBAC chạy trên đó xanh vô nghĩa.
- Khoá ký + issuer của ServiceAccount (`--service-account-signing-key-file`,
  `--service-account-issuer=https://kubernetes.default.svc`) — `TokenRequest` cần chúng.
- Audit log theo `deploy/envtest/audit-policy.yaml` (mức `Metadata`, không thân request —
  thân `TokenRequest`/`TokenReview` mang token).
- Token quản trị **không ra màn hình**: nó chỉ nằm trong `real.env` (quyền 0600, thư mục
  `$UDP_ENVTEST_DIR`, mặc định `~/.udp-envtest`).

## Giới hạn đã đo (Plan #68, R6)

- **Mỗi lượt `test:real` phải chạy lại `up.sh`.** Mỗi lần chạy dựng etcd mới: envtest không
  có controller namespace, nên namespace đã xoá kẹt `Terminating` tới khi dựng lại.
  `globalSetup` của bộ test ném lỗi rõ ràng ngay đầu nếu `udp-system` còn kẹt.
- **Không có node** (`UDP_REAL_KUBE_HAS_NODES=0`): các test chỉ chạy trên kind
  (NetworkPolicy kẹp của namespace env, `proxyService` tới Service thật) bị bỏ qua
  trên envtest.
- `kubectl auth can-i` trả sai cho tài nguyên chưa cài (CRD chưa có trong discovery) —
  bộ test gửi `SelfSubjectAccessReview` thẳng bằng `fetch`, không dùng `can-i`.
