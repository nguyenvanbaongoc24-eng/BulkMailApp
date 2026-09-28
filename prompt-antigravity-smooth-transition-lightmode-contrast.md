# PROMPT CHO ANTIGRAVITY — Tăng độ mượt chuyển tab/trang + Fix giao diện Light Mode "nhựa", thiếu tương phản

## Bối cảnh
Tool Automation CA2 hiện có 2 vấn đề về trải nghiệm/hiển thị cần cải thiện:
1. Khi click chuyển giữa các tab/menu (sidebar, tab lọc "Tất cả/Chữ ký số/BHXH/Hóa đơn điện tử", tab "Còn hạn/Hết hạn"...) cảm giác giật cục, thiếu chuyển động mượt.
2. Giao diện **Light Mode** (nền sáng) hiện tại nhìn "nhựa" (flat, thiếu chiều sâu), độ tương phản màu sắc chưa tối ưu (chữ/số liệu/badge khó phân biệt độ ưu tiên bằng mắt).

Đây là 2 vấn đề thuần về **UI/UX polish**, không phải thêm tính năng. Tuân thủ nguyên tắc: **CHỈ sửa phần hiển thị/CSS/animation, TUYỆT ĐỐI KHÔNG đổi logic xử lý dữ liệu, không đổi API call, không đổi cấu trúc component/props hiện có.**

---

## Phần 1: Tăng độ mượt khi chuyển tab / di chuyển giữa các mục

### Phạm vi áp dụng
- Menu sidebar bên trái (CA2 CRM, Bảng điều khiển, Chiến dịch email, Tài khoản Gmail, Báo cáo, Quản lý Báo giá, Kho Tài liệu Sales, các mục SEO Tools AI...).
- Tab lọc dịch vụ trên đầu trang CRM ("Tất cả / Chữ ký số / BHXH / Hóa đơn điện tử").
- Tab trạng thái ("Còn hạn / Hết hạn").
- Các dropdown filter ("Tất cả dịch vụ", "Mới nhất", "Tất cả năm", "Tất cả tháng", "Tất cả người phụ trách").

### Yêu cầu cụ thể
1. **Chuyển trang (route change)**: thêm hiệu ứng fade/slide nhẹ (150-250ms, dùng `ease-out`) khi nội dung chính thay đổi từ trang này sang trang khác, tránh hiện tượng "nhảy trắng" hoặc giật khi component re-render.
2. **Active state của sidebar item**: khi click chọn 1 mục menu, thanh highlight (hiện đang là viền tím bên trái + nền tím nhạt cho "CA2 CRM") cần có transition mượt khi di chuyển từ item này sang item khác — không đổi tức thì mà trượt/fade nhẹ (~150ms).
3. **Tab lọc (Tất cả/Chữ ký số/BHXH/Hóa đơn điện tử)**: thêm transition cho background + màu chữ khi active (hiện tại "Tất cả" có nền cam nhạt) — dùng `transition: all 0.2s ease` cho background-color và color, tránh đổi màu đột ngột.
4. **Hover state** cho toàn bộ button/tab/menu item: thêm `transition` mượt cho `background-color`, `transform` (có thể scale nhẹ 1.01-1.02 hoặc chỉ đổi màu, tuỳ độ phù hợp) để cảm giác phản hồi tức thì nhưng không giật.
5. **Dropdown filter mở/đóng**: thêm animation mở dropdown (fade + slide xuống nhẹ ~150ms) thay vì bật/tắt đột ngột.
6. **Danh sách khách hàng (bảng dữ liệu)**: khi lọc dữ liệu (đổi filter, tìm kiếm), nếu danh sách thay đổi, cân nhắc thêm hiệu ứng fade nhẹ cho các dòng mới xuất hiện thay vì render giật cục — nhưng ưu tiên performance, nếu danh sách dài (>50 dòng) thì bỏ animation cho từng dòng để tránh lag, chỉ fade nhẹ cho cả khối.
7. Toàn bộ animation nên dùng CSS transition/transform (GPU-accelerated: `transform`, `opacity`) thay vì animate `width/height/top/left` trực tiếp để đảm bảo mượt, tránh giật lag trên máy yếu.

---

## Phần 2: Fix giao diện Light Mode — giảm cảm giác "nhựa", tăng tương phản

### Vấn đề quan sát được
- Các card số liệu (334 Tổng khách hàng, 194 Đang hoạt động, 31 Sắp hết hạn, 109 Đã hết hạn) đang dùng nền trắng phẳng, viền mờ nhạt, thanh màu cam ở top card khá mỏng và không có chiều sâu — tổng thể phẳng như dán sticker (hiệu ứng "nhựa"/"flat" thiếu độ nổi khối).
- Độ tương phản giữa text phụ (label như "TỔNG KHÁCH HÀNG") và nền hơi thấp, khó đọc nhanh.
- Badge trạng thái (Đã thanh toán / Chưa thanh toán / Còn X ngày) dùng màu pastel nhạt trên nền tối của từng dòng — cần kiểm tra lại độ tương phản đảm bảo đạt chuẩn WCAG AA tối thiểu (tỷ lệ tương phản ≥ 4.5:1 cho text thường).

### Yêu cầu cụ thể
1. **Thêm chiều sâu (depth) cho card**: dùng shadow nhẹ nhiều lớp (`box-shadow` dạng layered, ví dụ kết hợp 1 shadow gần sát + 1 shadow lan toả nhẹ hơn) thay vì chỉ dùng border phẳng — giúp card "nổi" lên khỏi nền thay vì dính phẳng.
2. **Tăng độ tương phản chữ số liệu**: số liệu chính (334, 194, 31, 109) giữ đậm, nhưng label phụ bên dưới cần tăng độ đậm màu chữ (darker gray, ví dụ từ `#9ca3af` lên `#6b7280` hoặc đậm hơn) để dễ đọc hơn trên nền trắng.
3. **Cải thiện thanh màu top card**: thanh cam ở đầu mỗi card hiện khá mỏng/nhạt — có thể tăng độ đậm màu hoặc đổi thành dải gradient nhẹ, hoặc thay bằng icon + màu accent ở góc card để tạo điểm nhấn rõ ràng hơn thay vì chỉ 1 line mỏng.
4. **Nút hành động chính (Thêm mới, Lọc dữ liệu, Gửi Mail...)**: hiện màu cam solid phẳng — thêm subtle gradient hoặc shadow nhẹ dưới nút để tạo cảm giác nút "nhấn được" (button affordance) rõ ràng hơn, tránh cảm giác nút dán phẳng lên nền.
5. **Border/divider**: rà soát lại toàn bộ border giữa các khối (card, input, table row) trong Light Mode — dùng màu xám rất nhạt nhưng đủ rõ (ví dụ `rgba(0,0,0,0.08)` - `rgba(0,0,0,0.12)`) thay vì quá nhạt gây cảm giác "trôi", hoặc quá đậm gây cứng.
6. **Input/dropdown filter**: kiểm tra nền input (hiện có vẻ hơi xám hoà lẫn với nền trang) — tăng tương phản viền input để người dùng dễ nhận biết vùng có thể click/nhập liệu.
7. Đảm bảo các thay đổi ở Light Mode **KHÔNG ảnh hưởng tới Dark Mode** hiện tại đang dùng tốt — tách riêng biến CSS/theme token cho từng mode, không dùng chung giá trị cứng.

---

## Nguyên tắc bắt buộc
1. Chỉ sửa CSS/style/animation, không sửa logic component, không đổi cấu trúc dữ liệu hay API.
2. Làm theo 2 phần tách biệt (Phần 1: animation, Phần 2: light mode contrast) — hoàn thành và cho tôi xem/duyệt từng phần trước khi làm phần tiếp theo.
3. Dùng biến CSS (CSS variables/theme tokens) thay vì hardcode màu trực tiếp, để dễ maintain và đảm bảo nhất quán giữa Dark/Light mode.
4. Test kỹ hiệu năng: animation không được làm chậm trang khi danh sách dữ liệu dài (ví dụ bảng 300+ khách hàng).
5. Test trên cả Dark Mode và Light Mode sau khi sửa để đảm bảo không có regression.

## Output mong muốn
1. Danh sách file CSS/style có sửa.
2. Trước/sau: mô tả ngắn hoặc so sánh giá trị CSS cũ → mới cho từng điểm (đặc biệt bảng màu contrast ở Light Mode).
3. Xác nhận đã kiểm tra hiệu năng animation trên danh sách dữ liệu dài.
4. Xác nhận Dark Mode không bị ảnh hưởng.
