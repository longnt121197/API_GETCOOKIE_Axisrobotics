# Luong sign task trong Axis Portfolio -> History

Tai lieu nay ghi lai luong `sign task` duoc script `scripts/sign-axis-history-batch.mjs` su dung.

## Khi nao luong nay chay

- Script nay la workflow rieng, khong sua hay goi lai flow `get cookie`.
- Script mo/unlock OKX truoc, sau do mo `https://hub.axisrobotics.ai/?tab=portfolio`, vao tab `History`, va sign toan bo task con nut `Sign`.
- OKX dung lai `OKX_EXTENSION_ID` va `OKX_PASSWORD` trong `axis-cookies.env`; script khong viet lai flow unlock rieng.
- Session phai san sang tu truoc:
  - da dang nhap Axis
  - wallet da ket noi
  - neu trang roi ve `Log in` hoac `Continue with Wallet` thi script fail ro rang

## Tong quan nhanh

1. Start profile tu GPM va attach Playwright/CDP.
2. Mo/unlock OKX, dong tab extension, roi moi mo Axis `Portfolio`.
3. Vao `History`, doc danh sach task theo tung page.
  - neu thay `Request failed (status code: 429)`, bam `Points`, doi ngau nhien `3-5s`, roi bam lai `History`
  - thu toi da `5` vong; neu van 429 thi reload web va thu vao `History` them mot lan
4. Bo qua task da `Signed`; nhan ca hai nut hanh dong `Sign` va `Retry`.
5. Task con nut `Sign` thi script click va doi modal `Approve transaction`.
6. Neu khong thay modal nay sau `10s`, script doi du `10s`, reload web, vao lai `History`, quay lai dung page, va kiem tra lai task.
7. Neu thay modal:
  - doi nut `Approve` sang trang thai enabled/sang roi moi bam
  - theo doi trang thai `Loading...`
  - doi `Transaction complete!`
  - bam `All Done` hoac dong modal neu can
  - quay lai list va verify row doi thanh `Signed`
8. Neu task loi va chuyen thanh `Retry`, script tam hoan task do, sign them `3` task khac roi moi quay lai Retry.
9. Neu khong con task `Sign` de tao khoang cach, script doi `5s` roi quay lai task `Retry`.
10. Moi task duoc thu toi da `3` vong. Het `3` vong ma van chua `Signed` thi danh dau `failed`, nhung script van tiep tuc task khac.
11. Het task tren page hien tai thi script bam `Next` va chay den page cuoi.

## Chuoi UI can theo

### Buoc 1: Approve transaction

- Sau khi bam `Sign`, script doi modal voi text `Approve transaction`.
- Day la dau hieu workflow sign da vao dung state.
- Modal co the xuat hien truoc khi nut `Approve` bam duoc; script doi den khi nut enabled thay vi click ngay.

### Buoc 2: Loading...

- Sau khi bam `Approve`, nut chuyen sang `Loading...` trong luc Privy tao va gui transaction.
- Neu Loading dien ra qua nhanh khong kip quan sat, script van tiep tuc doi modal complete hoac row `Signed`.

### Buoc 3: Transaction complete!

- Sau khi bam `Approve`, script doi modal `Transaction complete!`.
- Script uu tien bam `All Done`.
- Neu `All Done` khong con thay nhung modal complete van mo, script thu dong modal.

### Buoc 4: History row Signed

- Ket qua chi duoc tinh la success khi row cua dung `taskId` doi thanh `Signed`.
- `tx hash` neu co thi script luu them vao JSON, nhung day khong phai dieu kien bat buoc de pass.

## Retry va recovery

### Khong thay History hoac trang bi den

- Moi luot script doi toi da `20s` de tim tab `History` va bang task.
- Neu trang den, khong thay `History`, bang History khong load, hoac trang tam thoi hien `Log in`/`Continue with Wallet`, script reload va thu lai.
- Script reload toi da `3` lan. Chi sau lan thu cuoi van khong thay History moi ghi loi profile.
- Recovery nay duoc dung ca luc mo History ban dau va luc quay lai History de kiem tra task.

### History bi 429

- Khi `History` hien `Request failed (status code: 429)`, script khong danh dau loi ngay.
- Script chuyen sang `Points`, doi ngau nhien tu `3s` den `5s`, sau do bam lai `History`.
- Thuc hien toi da `5` lan. Neu lan thu nam van 429, script reload trang va bam lai `History` mot lan cuoi.
- Neu sau reload van 429, profile duoc ghi loi `history_rate_limited` de retry sau.

### Nut Retry va khoang cach retry

- DOM History hien tai dung row `div.axis-list-item.axis-list-item-hoverable`; script van giu fallback cho DOM cu va table.
- `Retry` duoc xem la nut hanh dong hop le giong `Sign`.
- Khi mot attempt loi, task duoc dua vao hang doi Retry.
- Script uu tien xu ly them `3` task khac truoc khi quay lai task loi.
- Neu khong con task `Sign`, script doi `5s` roi moi lay task trong hang doi Retry.
- Tong ngan sach van la toi da `3` attempt cho moi task.

### Khong thay anh 1 trong 10 giay

- Day la case `approve_modal_not_found`.
- Script se:
  - doi du `10s`
  - reload page
  - vao lai `History`
  - quay lai dung `pageNumber`
  - tim lai dung `taskId`
- Neu row da thanh `Signed` sau khi reload thi van tinh success.

### Da xong modal nhung row chua doi Signed

- Day la case `signed_state_not_updated`.
- Script reload va vao lai `History` them mot lan de verify.
- Neu sau verify row van chua `Signed` thi fail attempt.

### Khong du gas

- `insufficient funds for gas` la loi terminal cua profile, khong dua vao hang doi Retry.
- Script dung profile, ghi `insufficient_gas`, va them profile vao file `axis-sign-tasks.insufficient-gas.txt`.

### Pagination loi

- Neu `Next` khong sang page moi, hoac signature cua page bi lap, script ghi `pagination_broken`.
- Neu loi nay xay ra sau khi da xu ly mot phan task thi profile se thanh `partial`.

## Output

Moi run tao mot thu muc `axis-sign-tasks-<dd-mm-yyyy-hh-mm>` chua:

- `axis-sign-tasks.json`
- `axis-sign-tasks.errors.json`
- `axis-sign-tasks.log`

JSON ket qua luu:

- `profileId`
- `profileName`
- `status`
- `errorCode`
- `errorMessage`
- `pagesVisited`
- `tasks`

Moi task luu:

- `taskId`
- `taskName`
- `pageNumber`
- `attempts`
- `action`
- `errorCode`
- `errorMessage`
- `txHash`

## Cac ma loi chinh

### Profile-level

- `gpm_start_failed`
- `cdp_attach_failed`
- `okx_prepare_failed`
- `portfolio_open_failed`
- `history_tab_missing`
- `history_table_missing`
- `history_rate_limited`
- `session_not_ready`
- `pagination_broken`

### Task-level

- `sign_button_missing`
- `approve_modal_not_found`
- `approve_click_failed`
- `transaction_retry_required`
- `complete_modal_not_found`
- `all_done_click_failed`
- `task_row_not_found_after_reload`
- `signed_state_not_updated`
- `task_retry_exhausted`
