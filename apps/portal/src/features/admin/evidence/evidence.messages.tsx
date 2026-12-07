import type { ReactNode } from "react";
import { count, defineMessages } from "../../../i18n";
import { formatNumber } from "../../../lib/format";
import type {
  EvidenceGroup,
  EvidenceStatus,
  ExperimentId,
} from "./experiments";

export interface ExperimentText {
  title: string;
  /** Phép đo chứng minh điều gì — một câu */
  proves: string;
  /** Với phép đo chưa có số: cần gì để đo */
  needs?: string;
}

/** [Plan #56] Chữ của trang "Bằng chứng thực nghiệm" (Bảng điều khiển nền tảng) */
export const evidenceMessages = defineMessages({
  vi: {
    title: "Bằng chứng thực nghiệm",
    lead: "Mọi phép đo của §14: đã có số, có số một phần, còn nợ, hay cần người thật. Biểu đồ đọc thẳng từ tệp kết quả trong repo, kèm nguồn để kiểm lại.",
    minis: {
      measured: (_n: number) => "phép đo §14 có số",
      contributions: (_n: number) => "đóng góp có từ 2 phép đo có số",
      debts: (_n: number) => "mục nợ kiểm chứng",
      latest: "lần đo mới nhất",
    },
    group: {
      C1: "C1 · Guarded rollout ở tầng flag, chung vòng điều khiển với canary",
      C2: "C2 · Ràng buộc capability giữa các domain",
      C3: "C3 · Ngữ nghĩa thất bại làm hợp đồng của adapter",
      base: "Số liệu nền của hệ thống",
      people: "Cần người dùng thật (§14.2)",
      extra: "Phép đo bổ sung",
    } satisfies Record<EvidenceGroup, string>,
    status: {
      measured: "Đã đo",
      partial: "Đo một phần",
      live: "Số sống",
      pending: "Chưa đo",
      people: "Cần người thật",
    } satisfies Record<EvidenceStatus, string>,
    supports: (codes: string) => `Bằng chứng cho ${codes}`,
    debts: (codes: string) => `Sổ nợ: ${codes}`,
    source: {
      file: "Tệp",
      measuredAt: (when: string) => `đo lúc ${when}`,
      commit: (sha: string) => `commit ${sha}`,
      dirty: (sha: string) =>
        `cây có thay đổi chưa commit (sha256 diff ${sha})`,
      clean: "cây sạch",
      machine: (cpu: string, cores: number, freeGiB: string) =>
        `${cpu}, ${formatNumber(cores)} luồng, RAM trống ${freeGiB} GiB`,
      earlier: (n: number) => `${formatNumber(n)} lần đo trước`,
      downloadRaw: "Tải tệp thô",
    },
    broken: (file: string) => `Tệp ${file} không đọc được theo schema`,
    noChart:
      "Đã có tệp thô, chưa có biểu đồ riêng cho phép đo này. Tải tệp để xem số.",
    loadFailed: "Không đọc được các tệp kết quả đo",
    experiment: {
      E1: {
        title: "Effort mở rộng adapter",
        proves:
          "Thêm tool hay domain mới không phải sửa gì ngoài thư mục adapter: đếm tệp ngoài adapter, lần phá interface, lần nới contract test.",
      },
      E2: {
        title: "Thời gian provisioning theo từng cloud",
        proves:
          "So sánh ba Cloud Adapter: trung vị và khoảng biến thiên của thời gian dựng mạng, cluster, domain.",
        needs:
          "Ba lần dựng thật trên mỗi cloud (AWS, GCP, Azure), trái yêu cầu chi phí 0 nên chưa đo.",
      },
      E3: {
        title: "Độ trễ đánh giá flag",
        proves:
          "Đánh giá cục bộ qua SDK OpenFeature thật dưới 1 ms hai bậc độ lớn. Đo trên runner CI: p99 SDK cao nhất 36,0 µs trên 9 ô, nhánh reportStats bật nằm trong 10% của nhánh tắt, đạt.",
      },
      E4: {
        title: "Độ trễ lan truyền thay đổi flag",
        proves:
          "Giá trị của change feed ba tầng: độ trễ và số byte mỗi thay đổi theo chế độ snapshot và delta, có và không có NOTIFY.",
      },
      "E4-segment": {
        title: "Lan truyền segment lớn qua change feed",
        proves:
          "Segment tới 4 MiB trên project 1, 5 và 10 environment: 36 ô không hết giờ, ô 1 KiB đi delta rẻ hơn snapshot, lô burst vượt 8 MiB rơi về snapshot too-large mà không mở mạch breaker. Đo ở hình học CI, đạt.",
      },
      E5: {
        title: "MTTD và MTTR của auto-rollback",
        proves:
          "Phép đo chính của C1: rollback ở mức flag so với mức service trên cùng kịch bản lỗi, đã đăng ký giả thuyết trước.",
        needs:
          "Prometheus, ba service và hai ứng dụng mẫu chạy thật, cộng kịch bản bơm lỗi của §13.4.",
      },
      E6: {
        title: "Tỉ lệ rollback nhầm",
        proves:
          "Cơ chế chống rollback nhầm: 20 lần gai lỗi thoáng qua với maxConsecutiveBreaches = 1 và = 2.",
        needs: "Cùng hạ tầng với E5.",
      },
      E7: {
        title: "Phân phối của consistent hashing",
        proves:
          "Chia nhóm người dùng đúng tỉ lệ: 1 000 000 userId qua đường đánh giá thật, kiểm định chi-square.",
      },
      E8: {
        title: "Capability validator đối chiếu oracle",
        proves:
          "Validator không bỏ sót tổ hợp sai: differential testing với oracle độc lập, rồi mutation testing.",
      },
      E9: {
        title: "Tài nguyên tiêu thụ của UDP",
        proves:
          "Tính khả thi vận hành: CPU và RAM của ba service khi rỗi và khi có 1 000 kết nối SDK.",
        needs:
          "Làn đêm của CI trên cụm kind ghi kết quả; tệp chính thức khi commit vào raw/.",
      },
      E10: {
        title: "DORA tính từ Event Store",
        proves:
          "Năm chỉ số DORA của luồng phát triển trên chính nền tảng, tính sống từ sự kiện deploy: có số kể cả khi chưa có người dùng ngoài.",
      },
      E11: {
        title: "Developer Experience (SUS)",
        proves:
          "Thang SUS 10 câu chuẩn hoá, 10 đến 15 sinh viên cùng một bộ nhiệm vụ.",
        needs: "Nhóm người dùng thật chịu thử.",
      },
      E12: {
        title: "Thời gian hoàn thành nhiệm vụ",
        proves: "Bấm giờ từng nhiệm vụ, so với tự dựng thủ công cùng stack.",
        needs: "Cùng nhóm người dùng của E11.",
      },
      E13: {
        title: "Tỉ lệ hoàn thành và lỗi thao tác",
        proves: "Quan sát trực tiếp, ghi lại điểm nghẽn.",
        needs: "Cùng nhóm người dùng của E11.",
      },
      E14: {
        title: "Chi phí cardinality của nhãn ff",
        proves:
          "Gắn nhãn theo nhánh flag chỉ CỘNG thêm series, không nhân chéo: số đo khớp công thức dự đoán.",
      },
      E15: {
        title: "Ma trận crash, đối chứng Terraform và Pulumi",
        proves:
          "Bằng chứng chính của C3: giết tiến trình ở từng điểm của lưới K1–K10, đếm tài nguyên trùng, mồ côi, can thiệp tay.",
        needs: "LocalStack và các ô EKS trên AWS thật.",
      },
      "I31-moto": {
        title: "Lưới khôi phục K1–K10 trên emulator AWS (Moto)",
        proves:
          "Máy trạng thái khôi phục hội tụ ở cả mười điểm crash trên một hiện thực cloud độc lập: 50/51 ô xanh, K3 và K10a xanh ở mọi step, không tạo trùng và không tài nguyên mồ côi. Đo trên CI 04/12/2026, đạt.",
      },
      E16: {
        title: "Ma trận drift, đối chứng Helm và Argo CD",
        proves:
          "Phát hiện nhưng không tự sửa: năm loại sửa đổi ngoài luồng, độ trễ phát hiện, diff có chỉ đúng chỗ.",
        needs: "Cụm thật với Helm và Argo CD cùng bộ công cụ.",
      },
      I34: {
        title: "I34 · Mất database 5 phút giữa lúc có traffic",
        proves:
          "Service 2 mất kết nối database vẫn trả cấu hình cũ, không đánh giá sai, và hội tụ lại khi nối.",
      },
      I24: {
        title: "I24 · Token cluster không chạm database hay log",
        proves:
          "Trên đường thật (PROVISION đầy đủ, API server thật): expiresAt của route cấp token bằng đúng exp của JWT (exp − iat = 3600 giây), và không token nào đã cấp xuất hiện trong database hay log Service 1.",
      },
      "portal-pagination": {
        title: "Danh sách flag của Portal",
        proves:
          "Một trang danh sách (200 flag × 3 env) trả trong 500 ms. Đo ở hình học CI: p95 98,9 ms, đạt.",
      },
      "stale-perf": {
        title: "Flag lâu không dùng ở 864 000 hàng thống kê",
        proves:
          "Hai route thống kê trả p95 trong 500 ms khi bảng giờ có 864 000 hàng. Đo ở hình học CI: stale p95 136,6 ms, stats p95 158,4 ms, đạt.",
      },
      "segment-cap-perf": {
        title: "Đường ghi segment ở trần 4 MiB",
        proves:
          "Project 10 environment với một segment ở đúng trần 4 MiB: transaction của PUT segment dưới 10 s và của POST flag dưới 2 s (trung vị 10 mẫu) ở hình học triển khai.",
        needs:
          "Một lượt dispatch job measure trên database scratch cùng vùng; script đo là bản dựng lại theo công thức của sổ nợ.",
      },
      "preflight-confidence": {
        title: "Preflight nêu đúng quyền thiếu và mức tin cậy",
        proves:
          "Với một IAM user AWS thật bị gỡ đúng eks:CreateCluster, preflight trả confidence exact và nêu đúng quyền bị gỡ, không thừa không thiếu.",
      },
      "kyverno-crd": {
        title: "Policy admission hợp lệ theo CRD thật",
        proves:
          "Policy chữ ký image mà UDP sinh ra qua được bộ kiểm dựng từ chính CRD của Kyverno 1.19.1, kèm một phép kiểm ngược: một policy sai bị từ chối.",
      },
      "chart-values": {
        title: "Khoá values của adapter so với chart thật",
        proves:
          "Khoá mà adapter đặt vào values của chart có tồn tại trong chart đó không. Helm bỏ qua khoá lạ trong im lặng, nên lệch khoá là một cấu hình không có tác dụng.",
      },
      "cluster-m0": {
        title: "Nền cụm đo kind và Calico",
        proves:
          "Cụm kind với Calico và metrics-server dựng được trên CI, Prometheus của domain Monitoring scrape được workload mẫu, tín hiệu node của bảng điều khiển nền tảng hết trạng thái không khả dụng.",
      },
      "cluster-m1": {
        title: "RED của Portal khớp Prometheus thật trên cụm",
        proves:
          "Chuỗi RED mà Portal đọc qua proxy của API server khớp từng điểm với PromQL viết tay trên cùng cụm, khoảng trống hiện là null thay vì 0, và Grafana mở được qua đúng lệnh port-forward mà Portal đưa ra.",
      },
      "cluster-m2": {
        title: "Tạo rollout thật trên cụm có Prometheus",
        proves:
          "Probe hai pha qua Prometheus thật của domain Monitoring, rollout tạo được và lên IN_PROGRESS với trọng số đúng, rollback khôi phục trọng số và kết thúc phiên ở trạng thái FAILED.",
      },
      "cluster-m3": {
        title: "Mất mạng thật trong cụm vẫn giữ giá trị cuối",
        proves:
          "Provider trong pod vẫn đánh giá đúng giá trị cuối suốt 300 giây ngắt mạng bằng NetworkPolicy và 300 giây Service 2 bị scale về 0, thời gian stale nằm trong cửa sổ đã đăng ký và đánh giá hội tụ sau khi mạng thông lại.",
      },
      "cluster-m4": {
        title: "Nền Kyverno trên cụm có registry thật",
        proves:
          "Pod ở namespace environment kéo được image từ registry TLS của cụm và digest khớp registry, admission controller của Kyverno sẵn sàng với policy chữ ký image đúng trường, và pod thăm dò mang image chưa ký sinh vi phạm trong PolicyReport.",
      },
      "cluster-m5": {
        title: "Chữ ký image kiểm lúc tạo pod trên cụm thật",
        proves:
          "Kyverno xác minh được chữ ký cosign không Rekor của UDP lúc tạo pod: image đã ký không vi phạm, image chưa ký sinh đúng một vi phạm kể cả ở initContainers và ephemeral container, image của project khác không bị bắt oan, spec của Deployment không đổi, và bỏ Secret ở namespace Kyverno thì chữ ký không kéo được.",
      },
      "vm-azure-real": {
        title: "Máy công khai chạy thật trên Azure",
        proves:
          "UDP chạy trên máy ảo Azure B2s_v2 thật ở Korea Central: chứng chỉ Let's Encrypt production đúng host, pod chạy đúng digest GHCR của commit phát hành (5/5), sao lưu lên Azure Blob bằng SAS thật rồi khôi phục khứ hồi, chi phí tín dụng khoảng 4,23 USD và hoá đơn thật bằng 0.",
      },
    } satisfies Record<ExperimentId, ExperimentText>,
    charts: {
      e1: {
        batches: "Tệp thay đổi mỗi đợt thêm tool",
        inside: "Trong thư mục adapter",
        outside: "Ngoài thư mục adapter",
        breaks: "lần phá interface",
        relaxations: "lần nới contract test",
        tools: "tool thêm sau tag",
        perTool: "tệp ngoài adapter mỗi tool",
        batch: "Đợt",
      },
      e3: {
        title: "Độ trễ đánh giá theo ô lưới",
        sdkP50: "SDK p50",
        sdkP99: "SDK p99",
        coreP50: "Lõi p50",
        coreP99: "Lõi p99",
        cell: "Ô lưới",
        cellLabel: (flags: number, rules: number) =>
          `${formatNumber(flags)} flag · ${formatNumber(rules)} rule`,
        remote: (p50: string, p99: string) =>
          `Đối chứng từ xa (OFREP): p50 ${p50}, p99 ${p99}.`,
      },
      e4: {
        latency: "Độ trễ lan truyền p50",
        bytes: "Byte mỗi thay đổi (phía máy chủ)",
        flags: "Số flag",
        flagsLabel: (n: number) => `${formatNumber(n)} flag`,
        mode: (mode: string, notify: boolean) =>
          `${mode} · ${notify ? "NOTIFY" : "poll"}`,
      },
      e7: {
        title: "χ² so với giá trị tới hạn (α = 0,001)",
        chi2: "χ²",
        critical: "Tới hạn",
        scenario: "Kịch bản",
        shares: "Tỉ lệ quan sát so với mong muốn",
        observed: "Quan sát",
        expected: "Mong muốn",
        variant: "Variant",
      },
      e8: {
        title: "17 mutant của validator",
        byDifferential: "Bị giết bởi differential",
        bySuiteOnly: "Chỉ bị giết bởi bộ test",
        survived: "Sống sót",
        oracle: "Mã lỗi oracle sinh ra",
      },
      e10: {
        window: "Cửa sổ",
        days: (n: number) => `${formatNumber(n)} ngày`,
        daily: "Deploy vào production mỗi ngày",
        success: "Thành công",
        failure: "Thất bại",
        table: "DORA theo project (env production)",
        project: "Project",
        deployments: "Deploy",
        frequency: "Mỗi ngày",
        leadTime: "Lead time (trung vị)",
        failureRate: "Change failure rate",
        recovery: "Khôi phục (trung vị)",
        none: "Chưa project nào có deploy vào production trong cửa sổ này.",
        idle: (n: number) =>
          `${formatNumber(n)} project có env production nhưng chưa deploy trong cửa sổ.`,
      },
      e14: {
        title: "Số series theo (T, V)",
        predicted: "Dự đoán",
        complete: "Đo, đủ tổ hợp",
        realistic: "Đo, traffic thực tế",
        cell: "Ô lưới",
        formula: (f: string) => `Công thức: ${f}`,
      },
      i34: {
        title: "Hội tụ sau khi nối lại",
        converged: "Hội tụ sau",
        limit: "Giới hạn",
        phase: "Pha",
        wrong: (n: number, total: number) =>
          `${formatNumber(n)} lượt sai hay lỗi trên ${formatNumber(total)} lượt đánh giá trong lúc mất database`,
      },
      flagList: {
        title: "Thời gian trả lời theo đường gọi",
        page: "Một trang",
        count: "Chỉ đếm",
        full: "Cả danh sách",
        threshold: "Ngưỡng 500 ms",
        route: "Đường gọi",
      },
    },
    unit: {
      us: (v: string) => `${v} µs`,
      ms: (v: string) => `${v} ms`,
      s: (v: string) => `${v} s`,
      bytes: (v: string) => `${v} B`,
      perDay: (v: string) => `${v}/ngày`,
    },
    csvName: (id: string, chart: string) => `${id}-${chart}.csv`,
    rich: {
      ofTotal: (value: ReactNode, total: number) => (
        <>
          {value}/{formatNumber(total)}
        </>
      ),
    },
  },
  en: {
    title: "Experimental evidence",
    lead: "Every measurement of §14: measured, partly measured, still owed, or needing real users. Charts read straight from the result files in the repo, with their source so you can check them.",
    minis: {
      measured: (n: number) =>
        n === 1 ? "§14 measurement with data" : "§14 measurements with data",
      contributions: (n: number) =>
        n === 1
          ? "contribution backed by 2+ measurements"
          : "contributions backed by 2+ measurements",
      debts: (n: number) =>
        n === 1 ? "open verification item" : "open verification items",
      latest: "latest measurement",
    },
    group: {
      C1: "C1 · Guarded rollout at the flag layer, one control loop with canary",
      C2: "C2 · Capability constraints across domains",
      C3: "C3 · Failure semantics as the adapter contract",
      base: "System baseline figures",
      people: "Needs real users (§14.2)",
      extra: "Supplementary measurements",
    },
    status: {
      measured: "Measured",
      partial: "Partly measured",
      live: "Live",
      pending: "Not measured",
      people: "Needs real users",
    },
    supports: (codes: string) => `Evidence for ${codes}`,
    debts: (codes: string) => `Open items: ${codes}`,
    source: {
      file: "File",
      measuredAt: (when: string) => `measured ${when}`,
      commit: (sha: string) => `commit ${sha}`,
      dirty: (sha: string) =>
        `working tree had uncommitted changes (diff sha256 ${sha})`,
      clean: "clean working tree",
      machine: (cpu: string, cores: number, freeGiB: string) =>
        `${cpu}, ${formatNumber(cores)} threads, ${freeGiB} GiB free RAM`,
      earlier: (n: number) => count(n, "earlier run", "earlier runs"),
      downloadRaw: "Download raw file",
    },
    broken: (file: string) => `The file ${file} does not match its schema`,
    noChart:
      "A raw file exists, but this measurement has no chart yet. Download the file to read the figures.",
    loadFailed: "Could not read the measurement files",
    experiment: {
      E1: {
        title: "Adapter extension effort",
        proves:
          "Adding a tool or a domain needs no change outside the adapter folder: files outside adapters, interface breaks, contract test relaxations.",
      },
      E2: {
        title: "Provisioning time per cloud",
        proves:
          "Compares the three Cloud Adapters: median and spread of network, cluster and domain setup time.",
        needs:
          "Three real provisioning runs on each cloud (AWS, GCP, Azure), which the zero-cost rule rules out for now.",
      },
      E3: {
        title: "Flag evaluation latency",
        proves:
          "Local evaluation through the real OpenFeature SDK is two orders of magnitude below 1 ms. Measured on a CI runner: highest SDK p99 36.0 µs across 9 cells, and the reportStats-on branch stays within 10% of the off branch, meets it.",
      },
      E4: {
        title: "Flag change propagation delay",
        proves:
          "The value of the three-tier change feed: delay and bytes per change for snapshot and delta, with and without NOTIFY.",
      },
      "E4-segment": {
        title: "Large segment propagation through the change feed",
        proves:
          "Segments up to 4 MiB on projects with 1, 5 and 10 environments: 36 cells with no timeouts, the 1 KiB cells take delta for fewer bytes than snapshot, and a burst batch over 8 MiB falls back to a too-large snapshot without opening the breaker. Measured at CI geometry, meets it.",
      },
      E5: {
        title: "Auto-rollback MTTD and MTTR",
        proves:
          "The main C1 measurement: flag-level versus service-level rollback on the same fault scenario, hypotheses registered in advance.",
        needs:
          "Prometheus, the three services and two sample apps running for real, plus the fault injection scenario of §13.4.",
      },
      E6: {
        title: "False rollback rate",
        proves:
          "The anti false-rollback mechanism: 20 transient error spikes with maxConsecutiveBreaches = 1 and = 2.",
        needs: "The same infrastructure as E5.",
      },
      E7: {
        title: "Consistent hashing distribution",
        proves:
          "Users are split in the intended proportions: 1,000,000 user IDs through the real evaluation path, chi-square test.",
      },
      E8: {
        title: "Capability validator against an oracle",
        proves:
          "The validator misses no invalid combination: differential testing against an independent oracle, then mutation testing.",
      },
      E9: {
        title: "UDP resource usage",
        proves:
          "Operational feasibility: CPU and RAM of the three services when idle and with 1,000 SDK connections.",
        needs:
          "The nightly CI lane on a kind cluster records it; the file becomes official when committed to raw/.",
      },
      E10: {
        title: "DORA from the Event Store",
        proves:
          "The five DORA metrics of development on the platform itself, computed live from deployment events, available even without outside users.",
      },
      E11: {
        title: "Developer Experience (SUS)",
        proves:
          "The standard 10-item SUS scale, 10 to 15 students on the same set of tasks.",
        needs: "A group of real users willing to try it.",
      },
      E12: {
        title: "Time on task",
        proves:
          "Timing each task, compared with building the same stack by hand.",
        needs: "The same users as E11.",
      },
      E13: {
        title: "Completion rate and usage errors",
        proves: "Direct observation, noting where people get stuck.",
        needs: "The same users as E11.",
      },
      E14: {
        title: "Cardinality cost of the ff label",
        proves:
          "Labelling by flag branch only ADDS series, it does not multiply them: measured counts match the predicted formula.",
      },
      E15: {
        title: "Crash matrix against Terraform and Pulumi",
        proves:
          "The main C3 evidence: kill the process at every point of the K1–K10 grid, count duplicate and orphaned resources and manual fixes.",
        needs: "LocalStack, and the EKS cells on real AWS.",
      },
      "I31-moto": {
        title: "K1–K10 recovery grid on the AWS emulator (Moto)",
        proves:
          "The recovery state machine converges at all ten crash points on an independent cloud implementation: 50/51 cells green, K3 and K10a green at every step, no duplicates and no orphaned resources. Measured on CI 04/12/2026, meets it.",
      },
      E16: {
        title: "Drift matrix against Helm and Argo CD",
        proves:
          "Detect but never auto-fix: five kinds of out-of-band changes, detection delay, and whether the diff points at the exact change.",
        needs: "A real cluster with Helm and Argo CD on the same tools.",
      },
      I34: {
        title: "I34 · Five-minute database outage under traffic",
        proves:
          "Service 2 keeps serving the last configuration without wrong evaluations when the database is gone, and converges once it is back.",
      },
      I24: {
        title: "I24 · Cluster tokens never touch the database or logs",
        proves:
          "On the real path (full PROVISION, real API server): the token route's expiresAt equals the JWT exp exactly (exp − iat = 3600 seconds), and no issued token appears in the database or Service 1 logs.",
      },
      "portal-pagination": {
        title: "Portal flag list",
        proves:
          "One list page (200 flags × 3 environments) answers within 500 ms. Measured at CI geometry: p95 98.9 ms, meets it.",
      },
      "stale-perf": {
        title: "Stale flags at 864,000 statistic rows",
        proves:
          "Both statistics routes answer at p95 within 500 ms with 864,000 hourly rows. Measured at CI geometry: stale p95 136.6 ms, stats p95 158.4 ms, meets it.",
      },
      "segment-cap-perf": {
        title: "Segment write path at the 4 MiB cap",
        proves:
          "A 10-environment project with one segment exactly at the 4 MiB cap: the segment PUT transaction stays under 10 s and the flag POST transaction under 2 s (median of 10 samples) at deployment geometry.",
        needs:
          "One dispatched measure job run on a same-region scratch database; the measurement script is rebuilt from the debt ledger formula.",
      },
      "preflight-confidence": {
        title: "Preflight names the missing permission and its confidence",
        proves:
          "With a real AWS IAM user missing exactly eks:CreateCluster, preflight returns exact confidence and names precisely the removed permission, nothing extra, nothing missing.",
      },
      "kyverno-crd": {
        title: "Admission policy valid against the real CRD",
        proves:
          "The image-signature policy UDP generates passes a validator built from Kyverno 1.19.1's own CRD, plus a reverse check: a wrong policy is rejected.",
      },
      "chart-values": {
        title: "Adapter values keys against the real chart",
        proves:
          "Whether the keys an adapter sets in a chart's values exist in that chart. Helm ignores unknown keys silently, so a mismatched key is configuration with no effect.",
      },
      "cluster-m0": {
        title: "Kind and Calico measurement cluster foundation",
        proves:
          "The kind cluster with Calico and metrics-server builds on CI, the Monitoring domain Prometheus scrapes the sample workload, and the platform dashboard node signal leaves the unavailable state.",
      },
      "cluster-m1": {
        title: "Portal RED matches real Prometheus on the cluster",
        proves:
          "The RED series Portal reads through the API server proxy matches hand-written PromQL point by point on the same cluster, gaps render as null instead of 0, and Grafana opens through the exact port-forward command Portal prints.",
      },
      "cluster-m2": {
        title: "Real rollout creation on the cluster with Prometheus",
        proves:
          "The two-phase probe passes against the Monitoring domain Prometheus, the rollout is created and reaches IN_PROGRESS with the right weights, and rollback restores the weights and ends the session FAILED.",
      },
      "cluster-m3": {
        title: "Real network loss in the cluster keeps the last value",
        proves:
          "The in-pod provider keeps evaluating the last value through 300 seconds of NetworkPolicy egress loss and 300 seconds with Service 2 scaled to zero, stale stays inside the registered window, and evaluation converges once the network returns.",
      },
      "cluster-m4": {
        title: "Kyverno foundation on a cluster with a real registry",
        proves:
          "A pod in an environment namespace pulls the image from the cluster TLS registry with a digest matching the registry, the Kyverno admission controller is ready with the image-signature policy carrying the right fields, and a probe pod with an unsigned image produces a PolicyReport violation.",
      },
      "cluster-m5": {
        title: "Image signatures verified at pod creation on a real cluster",
        proves:
          "Kyverno verifies UDP cosign signatures without Rekor at pod creation: a signed image produces no violation, an unsigned image produces exactly one violation including in initContainers and ephemeral containers, another project image is not falsely flagged, the Deployment spec stays unchanged, and removing the Secret in the Kyverno namespace makes the signature unreachable.",
      },
      "vm-azure-real": {
        title: "Public machine running for real on Azure",
        proves:
          "UDP runs on a real Azure B2s_v2 virtual machine in Korea Central: a production Let's Encrypt certificate for the host, pods running exactly the GHCR digests of the release commit (5/5), backup to Azure Blob over a real SAS with a restore round trip, about 4.23 USD of gifted credit and a real invoice of zero.",
      },
    },
    charts: {
      e1: {
        batches: "Files changed per tool batch",
        inside: "Inside the adapter folder",
        outside: "Outside the adapter folder",
        breaks: "interface breaks",
        relaxations: "contract test relaxations",
        tools: "tools added after the tag",
        perTool: "files outside adapters per tool",
        batch: "Batch",
      },
      e3: {
        title: "Evaluation latency per grid cell",
        sdkP50: "SDK p50",
        sdkP99: "SDK p99",
        coreP50: "Core p50",
        coreP99: "Core p99",
        cell: "Grid cell",
        cellLabel: (flags: number, rules: number) =>
          `${count(flags, "flag", "flags")} · ${count(rules, "rule", "rules")}`,
        remote: (p50: string, p99: string) =>
          `Remote baseline (OFREP): p50 ${p50}, p99 ${p99}.`,
      },
      e4: {
        latency: "Propagation delay p50",
        bytes: "Bytes per change (server side)",
        flags: "Flags",
        flagsLabel: (n: number) => count(n, "flag", "flags"),
        mode: (mode: string, notify: boolean) =>
          `${mode} · ${notify ? "NOTIFY" : "poll"}`,
      },
      e7: {
        title: "χ² against the critical value (α = 0.001)",
        chi2: "χ²",
        critical: "Critical value",
        scenario: "Scenario",
        shares: "Observed versus intended share",
        observed: "Observed",
        expected: "Intended",
        variant: "Variant",
      },
      e8: {
        title: "The validator's 17 mutants",
        byDifferential: "Killed by differential testing",
        bySuiteOnly: "Killed by the test suite only",
        survived: "Survived",
        oracle: "Error codes produced by the oracle",
      },
      e10: {
        window: "Window",
        days: (n: number) => count(n, "day", "days"),
        daily: "Deployments to production per day",
        success: "Succeeded",
        failure: "Failed",
        table: "DORA per project (production environment)",
        project: "Project",
        deployments: "Deployments",
        frequency: "Per day",
        leadTime: "Lead time (median)",
        failureRate: "Change failure rate",
        recovery: "Recovery (median)",
        none: "No project deployed to production in this window.",
        idle: (n: number) =>
          `${count(n, "project has", "projects have")} a production environment but no deployment in the window.`,
      },
      e14: {
        title: "Series count per (T, V)",
        predicted: "Predicted",
        complete: "Measured, all combinations",
        realistic: "Measured, realistic traffic",
        cell: "Grid cell",
        formula: (f: string) => `Formula: ${f}`,
      },
      i34: {
        title: "Convergence after reconnecting",
        converged: "Converged after",
        limit: "Limit",
        phase: "Phase",
        wrong: (n: number, total: number) =>
          `${formatNumber(n)} wrong or failed evaluations out of ${formatNumber(total)} during the outage`,
      },
      flagList: {
        title: "Response time per call",
        page: "One page",
        count: "Count only",
        full: "Full list",
        threshold: "500 ms threshold",
        route: "Call",
      },
    },
    unit: {
      us: (v: string) => `${v} µs`,
      ms: (v: string) => `${v} ms`,
      s: (v: string) => `${v} s`,
      bytes: (v: string) => `${v} B`,
      perDay: (v: string) => `${v}/day`,
    },
    csvName: (id: string, chart: string) => `${id}-${chart}.csv`,
    rich: {
      ofTotal: (value: ReactNode, total: number) => (
        <>
          {value}/{formatNumber(total)}
        </>
      ),
    },
  },
});
