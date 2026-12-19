# Việc còn dở

DefeatScript 1.8.0 đã hỗ trợ đủ 4 thay đổi trong changelog Discord ngày 17/12/2026: Collapsible, Overflow Menu, Color Picker và kích thước Thumbnail. Đã có test và đã phát hành.

## Chưa làm (tuỳ chọn)

- [ ] Bản `...To` / `...Of` để thêm hoặc sửa collapsible và overflow menu trên tin nhắn đã gửi, giống `$addButtonTo`. Hiện chỉ `$disableComponentsOf` và `$deleteComponentFrom` tác động được vào chúng.
- [ ] `$getMessage`: chưa có property đọc `size` của thumbnail, các item của collapsible và các group của overflow menu. Hiện chỉ có `components` hoặc `accessory` trả về dạng JSON.
- [ ] AVIF trên CDN (changelog 04/12/2026): các hàm avatar và icon đã nhận đuôi `avif`, nhưng chưa thêm `?animated=true` cho ảnh động.
- [ ] Trường `actor` của tin nhắn hệ thống USER_JOIN (changelog 30/11/2026), tức người đã thêm bot: chưa có hàm đọc.
- [ ] Audio link preview (changelog 23/11/2026): chưa có property cho embed loại `audio`.

## Các repo liên quan

- DefeatStudio: đang làm dở, xem `TODO.md` trong repo DefeatStudio.
- DefeatLSP: chưa phát hành bản mang DefeatScript 1.8.0.
- Docs: xem `apps/docs/TODO.md` trong repo web, chưa deploy.
