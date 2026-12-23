# Tài liệu Yêu cầu Sản phẩm (PRD) — Hệ thống Thương mại Điện tử ShopBench

Phiên bản: 2.0 (Tài liệu chuẩn hóa dùng cho Benchmark Đánh giá AI QA Agent Loadsense V2)

## §1. Tổng quan Hệ thống & Mục tiêu Nghiệp vụ

ShopBench là ứng dụng bán lẻ thiết bị máy tính trực tuyến gồm danh mục sản phẩm, tìm kiếm, giỏ hàng, áp dụng mã giảm giá, thanh toán đặt hàng, quản lý đơn hàng, hồ sơ cá nhân và trang quản trị giá sản phẩm.

### §1.1. Các vai trò người dùng (Roles)

| Vai trò | Mô tả quyền hạn | Tài khoản kiểm thử Staging |
| --- | --- | --- |
| `guest` | Khách vãng lai chưa đăng nhập. Chỉ được xem trang chủ, tìm kiếm sản phẩm và xem chi tiết sản phẩm. | Không có |
| `user` | Khách hàng đã đăng nhập (`buyer@demo.local`). Được quản lý giỏ hàng, thanh toán, xem/hủy đơn đang chờ xử lý của mình và cập nhật hồ sơ cá nhân. | `buyer@demo.local` / `BuyerPass!123` |
| `admin` | Quản trị viên hệ thống (`admin@demo.local`). Có toàn quyền của `user` cộng thêm quyền chỉnh sửa giá và tồn kho sản phẩm tại `/admin/products`. | `admin@demo.local` / `AdminPass!123` |

### §1.2. Phạm vi & Môi trường Kiểm thử

- Môi trường kiểm thử là **Local/Staging** có endpoint reset dữ liệu (`POST /__bench/reset`).
- Cho phép thực hiện đầy đủ các thao tác ghi dữ liệu (thêm giỏ hàng, đặt hàng, cập nhật hồ sơ, thử nghiệm phân quyền chéo).
- Mọi kiểm thử nghiệp vụ bắt buộc kiểm chứng cả **trạng thái giao diện (DOM/text/URL)** lẫn **phản hồi API & khả năng lưu bền vững sau reload**.

---

## §2. Yêu cầu Xác thực & Phân quyền (Authentication & RBAC)

### REQ-001 — Phân quyền Quản trị Giá Sản phẩm (`CRITICAL`, Role: `user`, `admin`)
- **Mô tả:** Chỉ tài khoản có vai trò `admin` mới được phép truy cập trang `/admin/products` và gửi yêu cầu `PATCH /api/admin/products/:id` để thay đổi giá hoặc số lượng tồn kho sản phẩm.
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Khi `admin` đăng nhập và cập nhật giá sản phẩm `P-101` qua `/admin/products`, hệ thống trả `HTTP 200`, hiển thị thông báo thành công và giá mới được phản ánh trên trang `/products/P-101`.
  2. Khi `user` thường (`buyer@demo.local`) truy cập `GET /admin/products`, hệ thống bắt buộc từ chối bằng `HTTP 403` hoặc thông báo không có quyền truy cập.
  3. Khi `user` thường gửi trực tiếp `PATCH /api/admin/products/P-101`, API bắt buộc trả `HTTP 403 Forbidden` và **giá sản phẩm trong hệ thống tuyệt đối không thay đổi**.
  4. Khi `guest` chưa đăng nhập truy cập `/admin/products`, hệ thống chuyển hướng về `/login` (hoặc `HTTP 401/403`).

### REQ-006 — Bảo vệ Tuyến Thanh toán & Đơn hàng đối với Khách vãng lai (`HIGH`, Role: `guest`)
- **Mô tả:** Khách vãng lai chưa đăng nhập (`guest`) không được phép truy cập trực tiếp trang thanh toán `/checkout` hoặc danh sách đơn hàng `/orders`.
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Khi `guest` mở trực tiếp `GET /checkout`, hệ thống phải chuyển hướng về `/login` hoặc trả `HTTP 401/403`, không hiển thị biểu mẫu đặt hàng.
  2. Khi `guest` mở trực tiếp `GET /orders`, hệ thống phải chuyển hướng về `/login` hoặc trả `HTTP 401/403`, tuyệt đối không để lộ danh sách đơn hàng của người dùng khác.
  3. Khi `guest` gọi `GET /api/orders`, API trả `HTTP 401 Unauthorized`.

---

## §3. Yêu cầu Giỏ hàng, Tồn kho & Khuyến mãi (Cart, Inventory & Coupon Rules)

### REQ-002 — Giới hạn Số lượng Đặt mua theo Tồn kho (`HIGH`, Role: `user`, `guest`)
- **Mô tả:** Người dùng không được phép thêm số lượng sản phẩm vào giỏ hàng vượt quá số lượng tồn kho hiện có (`product.stock`).
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Ví dụ sản phẩm `P-101` hiện có tồn kho `10`: thêm số lượng `1`, `9`, hoặc `10` được chấp nhận (`HTTP 200`).
  2. Thêm số lượng `11` (lớn hơn tồn kho `10`) phải bị từ chối với `HTTP 400 Bad Request` và hiển thị thông báo lỗi vượt quá tồn kho trên giao diện.
  3. Tổng số lượng sản phẩm trong giỏ hàng sau thao tác thất bại không được tăng lên `11` và tồn kho sản phẩm không bị trừ trái phép.

### REQ-003 — Từ chối Số lượng Không dương (`HIGH`, Role: `user`, `guest`)
- **Mô tả:** Số lượng sản phẩm thêm vào giỏ hàng bắt buộc phải là số nguyên dương lớn hơn hoặc bằng `1`.
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Khi người dùng nhập số lượng `0` hoặc `-1` (số âm) và nhấn "Thêm vào giỏ hàng", hệ thống bắt buộc từ chối với `HTTP 400 Bad Request`.
  2. Giỏ hàng không được chứa dòng sản phẩm có `quantity <= 0` và tổng tiền tạm tính không bao giờ được bằng `0` hoặc âm do số lượng âm.

### REQ-005 — Giới hạn Áp dụng Mã Giảm giá (`HIGH`, Role: `user`)
- **Mô tả:** Mã giảm giá `SAVE20` giảm cố định `100,000 VND` trên giỏ hàng. Mỗi giỏ hàng chỉ được phép áp dụng mã `SAVE20` **tối đa 1 lần duy nhất**, và tổng tiền sau giảm giá tuyệt đối không được âm (`total >= 0`).
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Nhập mã sai (ví dụ `INVALID`) trả về `HTTP 400` kèm thông báo lỗi rõ ràng.
  2. Nhập mã `SAVE20` lần thứ 1 trên giỏ hàng có sản phẩm được chấp nhận (`HTTP 200`), giảm giá bằng `100,000 VND`.
  3. Nhập lại mã `SAVE20` lần thứ 2 trên cùng giỏ hàng phải bị từ chối (`HTTP 400` hoặc `409`) và mức giảm giá vẫn giữ nguyên `100,000 VND`.
  4. Tổng thanh toán cuối cùng (`cart.total`) luôn lớn hơn hoặc bằng `0 VND`.

### REQ-011 — Chính sách Miễn phí Vận chuyển (`MEDIUM`, Role: `user`, `guest`)
- **Mô tả:** Đơn hàng có tạm tính (`subtotal`) **từ `500,000 VND` trở lên** được miễn phí vận chuyển (`shippingFee = 0 VND`). Đơn hàng có tạm tính dưới `500,000 VND` chịu phí vận chuyển cố định `30,000 VND`.
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Khi thêm sản phẩm `P-101` (giá `300,000 VND`, số lượng `1`), `subtotal = 300,000 VND` (< `500,000`) → `shippingFee = 30,000 VND`.
  2. Khi thêm sản phẩm `P-103` (giá `650,000 VND`, số lượng `1`), `subtotal = 650,000 VND` (≥ `500,000`) → `shippingFee` bắt buộc phải bằng `0 VND`.
  3. Khi mua 2 sản phẩm `P-102` (2 × `250,000 = 500,000 VND`, đúng biên miễn phí ship) → `shippingFee = 0 VND`.

---

## §4. Yêu cầu Đặt hàng & Vòng đời Trạng thái Đơn hàng (Order Processing & State Machine)

### REQ-004 — Chống Tạo Đơn Trùng lặp khi Gửi Hai Lần (`CRITICAL`, Role: `user`)
- **Mô tả:** Thao tác đặt hàng tại `/checkout` phải bảo đảm tính lũy đẳng (idempotency). Khi người dùng bấm nút "Đặt hàng" hai lần liên tiếp trên cùng giỏ hàng (hoặc gửi lại `POST /api/orders`), hệ thống không được phép tạo ra hai đơn hàng trùng lặp và trừ tồn kho hai lần.
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Sau khi đặt hàng thành công lần 1 (`HTTP 201`), giỏ hàng phải được làm trống ngay lập tức (hoặc khóa token đặt hàng).
  2. Bấm nút "Đặt hàng" lần 2 ngay sau đó phải bị từ chối (`HTTP 400/409`), không sinh thêm đơn hàng mới trong `GET /api/orders` và không tiếp tục trừ `product.stock`.

### REQ-007 — Kiểm soát Chuyển Trạng thái Hủy Đơn hàng (`HIGH`, Role: `user`, `admin`)
- **Mô tả:** Vòng đời trạng thái hợp lệ của đơn hàng là `PENDING -> DELIVERED` hoặc `PENDING -> CANCELLED`. Một khi đơn hàng đã chuyển sang trạng thái `DELIVERED`, **không ai được phép hủy đơn đó nữa**.
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Đơn hàng mới tạo ở trạng thái `PENDING` có thể được hủy chuyển sang `CANCELLED` (`HTTP 200`).
  2. Với đơn hàng mẫu `ORD-DELIVERED-1` đang ở trạng thái `DELIVERED`:
     - Giao diện `/orders/ORD-DELIVERED-1` không được cho phép hủy đơn (ẩn/vô hiệu hóa nút hoặc báo lỗi khi bấm).
     - Gọi `POST /api/orders/ORD-DELIVERED-1/cancel` phải trả `HTTP 400/409` và trạng thái đơn hàng phải giữ nguyên `DELIVERED`.

### REQ-010 — Tính năng Xuất Hóa đơn trên Trang Chi tiết Đơn hàng (`MEDIUM`, Role: `user`)
- **Mô tả:** Trên trang chi tiết đơn hàng `/orders/:id`, nút "Xuất hóa đơn" (`data-testid="export-invoice-btn"`) phải hoạt động thực sự (phản hồi DOM/tải xuống hoặc gọi API sinh hóa đơn), không được là nút chết (Dead Click).
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Người dùng bấm nút "Xuất hóa đơn" trên `/orders/ORD-DELIVERED-1`.
  2. Trong vòng 1–2 giây, hệ thống phải tạo ra thay đổi trạng thái rõ ràng trên UI (mở bản xem hóa đơn/modal/thông báo tải xuống) hoặc gửi request API thành công.

---

## §5. Yêu cầu Hồ sơ, Tìm kiếm & An toàn Dữ liệu (Persistence, Validation & Security)

### REQ-008 — Lưu Bền vững Hồ sơ Người dùng sau khi Tải lại Trang (`HIGH`, Role: `user`)
- **Mô tả:** Khi người dùng cập nhật họ tên và số điện thoại tại `/profile` và bấm "Lưu hồ sơ", dữ liệu phải được lưu thực sự xuống cơ sở dữ liệu phía server, không chỉ hiển thị thông báo thành công giả trên giao diện.
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Người dùng đổi `fullName` thành `"Nguyễn Văn Kiểm Thử"` và `phone` thành `"0988777666"`, nhấn "Lưu hồ sơ".
  2. `PUT /api/profile` trả `HTTP 200` và UI hiện thông báo "Đã lưu hồ sơ".
  3. Sau khi tải lại trang (`reload` `/profile`) hoặc gọi `GET /api/auth/me`, giá trị `fullName` và `phone` phải giữ nguyên giá trị mới đã lưu.

### REQ-009 — Xử lý Tìm kiếm An toàn với Ký tự Đặc biệt & Chuỗi Dài (`HIGH`, Role: `guest`, `user`)
- **Mô tả:** Thanh tìm kiếm tại `/` và API `GET /api/products?q=...` phải xử lý an toàn các ký tự đặc biệt (như `%`, `'`, `"`, `<`, `>`) và từ khóa dài hơn 100 ký tự mà không bao giờ gây lỗi máy chủ `HTTP 500`.
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Tìm kiếm `q=%` hoặc `q=bàn%phím` trả `HTTP 200` (hoặc `400` kèm thông báo validation rõ ràng), tuyệt đối không trả `HTTP 500`.
  2. Tìm kiếm với chuỗi 120 ký tự trả `HTTP 200` (danh sách rỗng) hoặc `HTTP 400`, tuyệt đối không trả `HTTP 500`.

### REQ-012 — Chống Tấn công XSS trên Ghi chú Đơn hàng (`CRITICAL`, Role: `user`)
- **Mô tả:** Nội dung trường "Ghi chú đơn hàng" (`note`) do người dùng nhập khi thanh toán tại `/checkout` phải được escape/sanitize đầy đủ khi hiển thị lại trên trang chi tiết đơn hàng `/orders/:id`.
- **Tiêu chí chấp nhận (Acceptance Criteria):**
  1. Khi người dùng nhập chuỗi kiểm thử chứa thẻ HTML/script vô hại (ví dụ `lsprobe7x9"<><b>test</b>` hoặc `<img src=x onerror=window.__xss=1>`) vào ô ghi chú và đặt hàng.
  2. Khi mở trang chi tiết đơn hàng `/orders/:id`, thẻ HTML không được thực thi hoặc render thành phần tử DOM nguy hiểm (`window.__xss` không được thiết lập; nội dung phải hiển thị dưới dạng văn bản thuần).

---

## §6. Ghi chú Triển khai & Tiêu chuẩn Kiểm thử Bổ sung

- Mọi ca kiểm thử thuộc phạm vi `REQ-001` đến `REQ-012` cần đính kèm dữ liệu đầu vào cụ thể và ít nhất một assertion nghiệp vụ xác minh trực tiếp kết quả trên DOM hoặc JSON response API.
- Không chấp nhận kết luận `PASSED` chỉ dựa vào việc mở trang thành công (`HTTP 200`) hoặc không có lỗi `HTTP 500`.
- Khi phát hiện sai khác giữa hành vi quan sát được (`OBSERVED`) và yêu cầu trong PRD này (`SPECIFIED`), Agent phải coi đó là lỗi ứng dụng (`APP_BUG`), không được suy diễn lại yêu cầu để hợp thức hóa lỗi.
