# Synthesia Key Lights: ghi chú nghiên cứu

**Trạng thái:** nghiên cứu sơ bộ; chưa có protocol capture hoặc kiểm chứng phần cứng. Không triển khai preset proprietary cho đến khi xác minh.

## Quan sát từ ảnh Synthesia

Ảnh danh sách **Key Lights** hiển thị các lựa chọn sau. Chú thích thiết bị là dấu hiệu tương thích được UI của Synthesia gợi ý, không phải tài liệu protocol:

| Tùy chọn | Thiết bị được ghi chú | Giả thuyết / điều đã biết | Còn cần xác minh |
|---|---|---|---|
| Finger-based channel | iPiano Model-U | Có thể chọn channel theo fingering của nốt. `Finger-based` gợi ý channel phụ thuộc số ngón; chưa biết mapping hoặc cách mã hóa. | Mapping tay/ngón → MIDI channel; giá trị khi fingering thiếu; có cần phân biệt tay trái/phải không. |
| Proprietary 1 | ONE Smart Piano, Piano LED Plus | Preset điều khiển đèn riêng cho những thiết bị được liệt kê. Synthesia xác nhận hỗ trợ key lights của “The ONE Smart Keyboard” trong release notes 10.4, nhưng ghi chú đó không công bố protocol. | Message bytes, framing, khởi tạo, note-off/clear, thiết bị/model và OS được hỗ trợ. |
| Proprietary 2 | Casiotone LK-S250 | Preset riêng cho model ghi trong UI; không suy ra đây là MIDI channel 17 hay một biến thể Note On thông thường. | Protocol thực tế; mapping pitch; init/clear; yêu cầu driver hoặc mode. |
| Proprietary 3 | Vangoa | Preset riêng mang nhãn hãng; ảnh không chỉ model cụ thể. Không suy ra tất cả đàn Vangoa hỗ trợ. | Model chính xác, firmware, protocol và khả năng tương thích thực tế. |

Nguồn ảnh do người dùng cung cấp: [ảnh danh sách Key Lights](file:///C:/Users/manh9/.gemini/antigravity-cli/brain/3a313778-a16b-4148-8c31-f3b3a5c02f3c/.user_uploaded/uploaded_media_1798002799842.png).

## Nguồn công khai đã kiểm tra

- [Synthesia release notes](https://synthesiagame.com/news): ghi chú Synthesia 10.4 nói hỗ trợ đèn “The ONE Smart Keyboard” trên iPad và Android. Đây chỉ xác nhận hỗ trợ sản phẩm, không mô tả gói MIDI hay chứng minh cách làm việc của `Proprietary 1` trên mọi platform.
- [Synthesia support](https://synthesiagame.com/support/) và [keyboard page](https://synthesiagame.com/keyboards): có trang hỗ trợ và thông tin keyboard, nhưng chưa xác nhận byte-level protocol của các preset trong ảnh.
- Synthesia forum hiện trả nội dung “Forum Pause” khi kiểm tra; không dùng làm bằng chứng protocol.
- Chưa tìm thấy tài liệu công khai đủ tin cậy để xác nhận preset proprietary dùng SysEx. **Không khẳng định SysEx là bắt buộc**; cần capture thực tế hoặc tài liệu từ hãng.
- MIDI channel 1–16 chỉ là channel tiêu chuẩn. `Proprietary 1–3` là tên preset trong UI, không phải channel MIDI số 17–19.

## Điểm nối hiện có trong PianoGame

- [`SessionNote`](../src/modules/game/playSession.ts): có `hand`, `finger` và `fingerSource`; dữ liệu cần thiết một phần đã tồn tại cho giả thuyết finger-based.
- [`AutoNotePlayer`](../src/modules/audio/autoNotePlayer.ts): `noteOnKeyLight` / `noteOffKeyLight` gửi đèn tách khỏi luồng tiếng qua output routing.
- [`webMidi`](../src/modules/midi/webMidi.ts): có quyền MIDI, liệt kê output và gửi Note On/Off; hiện không yêu cầu SysEx access.
- Chế độ numeric hiện chọn một channel riêng, zero-based trong config; không tác động MIDI channel phát âm thanh.

Nếu capture cho thấy cần SysEx, web app phải yêu cầu SysEx access rõ ràng khi gọi Web MIDI; Tauri/Electron cũng cần kiểm tra backend và permission tương ứng. Không thêm quyền hoặc gửi vendor messages trước khi có protocol đáng tin cậy.

## Kế hoạch xác minh trước khi code

1. Dùng đúng đàn/model/firmware được ghi trong UI; kết nối đàn làm **MIDI output** riêng cho Synthesia. Không nối cùng port phát vào MIDI input/loopback để tránh feedback.
2. Ghi lại MIDI bytes khi chọn preset, khi một note bật đèn, khi note tắt, khi dừng, pause, seek và clear. Tách event khởi tạo khỏi event note.
3. Với iPiano Model-U, phát cùng pitch trong khi đổi hand/finger (có cả nốt chưa gán finger); so sánh channel và payload. Chỉ kết luận mapping từ dữ liệu lặp lại được.
4. Với từng preset proprietary, kiểm tra Note On/Off, velocity, channel, pitch offset, SysEx/header/checksum, note-off/clear và trạng thái sau reconnect. Không dùng một model hãng làm bằng chứng cho model khác.
5. Thử protocol suy ra trên đúng phần cứng, kiểm tra không làm phát tiếng ngoài ý muốn và đèn không bị kẹt sau stop/pause/seek/disconnect.
6. Chỉ sau khi có capture lặp lại được hoặc spec của hãng: viết test byte-level với mock MIDI output, thêm preset opt-in riêng, rồi kiểm thử phần cứng.

**Quyết định hiện tại:** các preset có thể tái tạo về mặt kiến trúc, nhưng chưa đủ bằng chứng để triển khai mapping/message an toàn. Giữ nguyên tính năng numeric channel hiện có; không giả lập tên preset bằng cách gửi Note On tiêu chuẩn nếu chưa chứng minh nó điều khiển được đèn.
