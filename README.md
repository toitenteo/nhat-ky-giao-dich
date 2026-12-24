# TradeLog — Nhật Ký Giao Dịch Live & MT5 Manual Backtesting

Ứng dụng web PWA **1 file duy nhất (`index.html`)** phục vụ đồng thời **2 nhu cầu** trên cả **máy tính (Desktop)** và **điện thoại (Mobile)**:

1. **Backtest MT5 (chuẩn Trading Heroes):**
   - Tách riêng từng **Phiên Backtest** theo `System Name`, `Version (v1.0, v2.0...)`, `Test #`, `Cặp/Mã`, `Timeframe`, `Điều kiện thị trường (Trending / Ranging / Mixed)`.
   - Ghim **Trading Plan** ngay cạnh form ghi lệnh (Desktop 2 cột) để tránh sửa chiến lược giữa chừng, kèm cảnh báo nhẹ khi cỡ mẫu `< 30` lệnh.
   - Ghi chép tốc độ cao: tự giữ lại **Ngày/Giờ, Cặp tiền, % Risk** sau khi lưu; 3 nút bấm nhanh **`Chạm TP` / `Chạm SL` / `Hòa vốn`**; phím tắt **`Ctrl + Enter`**; tự động kiểm tra hướng SL hợp lệ.
   - Tự tính `Pips Risk`, `Pips Target`, `Pips Result`, `R:R`, `R-Multiple`, `Running Balance`, `Win/Loss`, `Cum Win %` và tính `$ P/L` theo **`% Risk` (lãi kép theo Running Balance hoặc cố định theo vốn gốc)**.
   - Bảng **Tổng hợp Backtest (`Backtest_Summary`)** kèm dòng **TOTAL / AVERAGE** giữa các cặp tiền và phiên bản.
2. **Nhật ký thực chiến (Live Journal):**
   - Quản lý nhiều **Sổ tài khoản độc lập** theo đơn vị tiền tệ (`USD`, `VND`, `USDT`).
   - Hỗ trợ đa thị trường:
     - **Forex:** `EUR/USD`, `GBP/USD`, `USD/JPY`, `USD/CAD` (có quy đổi ước tính USD cho cặp `USD/XXX`).
     - **CFD:** `XAU/USD`, `NAS100`, `USOIL`.
     - **Chứng khoán Việt Nam:** Cổ phiếu cơ sở `FPT`, `VCB`, `HPG` (mặc định Long, chọn nhập giá theo *Nghìn đồng* hoặc *Đồng*, tự ước tính phí mua/bán + thuế bán `0.1%`) và Phái sinh `VN30F1M` (Long/Short, `100.000 ₫/điểm/HĐ`).
   - Dễ dàng thêm/sửa/xóa mã mới trong tab **Cài đặt → Danh mục Instruments**.
3. **Đồng bộ Google Sheets nhanh (Delta Sync + Batch Write):**
   - **Local-first:** bấm Lưu ghi ngay vào trình duyệt (không lag), sau ~1.8 giây tự gom lô đẩy ngầm lên Google Sheet.
   - **Không quét lại toàn bảng:** lệnh mới nối 1 lần xuống cuối bảng (`setValues`), sửa/xóa chỉ tra 2 cột chỉ mục (`id`, `updatedAt`), xóa mềm (`deleted = 1`), và kéo dữ liệu tăng dần theo mốc `updatedAt > since`.
   - Bảo mật bằng `API_SECRET` tự đặt. **AI API Key chỉ lưu cục bộ trên máy**, tuyệt đối không gửi lên Google Sheet.

---

## Cấu trúc thư mục

- `index.html`: Toàn bộ giao diện + logic PWA (chạy trực tiếp bằng trình duyệt hoặc GitHub Pages).
- `apps-script/Code.gs`: Backend Google Apps Script dùng kiến trúc **Delta Sync + Batch Write** cho Google Sheets.
- `README.md`: Hướng dẫn cài đặt này.

---

## Hướng dẫn kết nối Google Sheets làm Backend (3 bước)

### Bước 1: Mở Apps Script từ Google Sheet database
1. Mở file Google Sheet **`TradeLog — Database & Backtest`** (gồm 4 tab: `Sessions`, `Trades`, `Backtest_Summary`, `Instruments`).
2. Trên thanh menu chọn **Tiện ích mở rộng (Extensions) → Apps Script**.

### Bước 2: Dán `Code.gs` và Triển khai Web App
1. Xóa code mẫu trong `Code.gs`, dán toàn bộ nội dung từ file [`apps-script/Code.gs`](./apps-script/Code.gs).
2. Đặt mã bí mật của riêng bạn bằng **1 trong 2 cách**:
   - Đổi giá trị `const DEFAULT_API_SECRET = 'THAY_MA_BI_MAT_CUA_BAN';` ở đầu file `Code.gs`, **hoặc**
   - Vào **Cài đặt dự án (Project Settings) → Thuộc tính tập lệnh (Script Properties)** → thêm khóa `API_SECRET`.
3. (Khuyên làm 1 lần) Chọn hàm `setupDatabase` trên thanh công cụ và bấm **Chạy (Run)** để cấp quyền truy cập bảng tính và kiểm tra đủ 4 tab.
4. Bấm **Triển khai (Deploy) → Triển khai mới (New deployment)**:
   - Chọn loại: **Ứng dụng web (Web app)**.
   - Thực thi với tư cách: **Tôi (Me)**.
   - Ai có quyền truy cập: **Bất kỳ ai (Anyone)** *(bảo vệ bằng `API_SECRET`)*.
5. Bấm **Triển khai** và sao chép **URL ứng dụng web** (`https://script.google.com/macros/s/.../exec`).

### Bước 3: Dán URL & Token vào TradeLog
1. Mở app TradeLog → Tab **Cài đặt** → mục **Đồng bộ Google Sheets (Delta Sync)**.
2. Dán **Apps Script Web App URL** và **Secret Token (`API_SECRET`)**.
3. Bấm **Lưu → Kiểm tra → Đồng bộ**.
4. Trên thiết bị thứ hai (ví dụ điện thoại), chỉ cần dán cùng URL & Token rồi bấm **Tải lại hết** lần đầu — các lần sau app sẽ tự đồng bộ 2 chiều cực nhanh.

---

## Cấu trúc 4 tab trong Google Sheet

| Tab | Vai trò |
| --- | --- |
| `Sessions` | Danh sách Sổ Live & Phiên Backtest (kèm `Trading Plan`, `Version`, `Test #`, `Market Condition`). |
| `Trades` | Nhật ký từng lệnh đầy đủ cột Trading Heroes (`Open Date/Time`, `Pair`, `Long/Short`, `Entry/Exit`, `SL/TP`, `Pips Risk/Target/Result`, `% Risk`, `R-Multiple`, `P/L`, `Running Balance`, `Outcome`, `Cum Win %`...) + trường Live. |
| `Backtest_Summary` | Bảng tổng hợp Backtest tự động bằng công thức Google Sheets (`COUNTIFS`, `SUMIFS`, `AVERAGEIFS`) kèm dòng **TOTAL / AVG**. |
| `Instruments` | Danh mục mã/cặp tiền và cấu hình `pipSize`, `contractSize`, `defaultFeeRate`, `allowShort`. |
