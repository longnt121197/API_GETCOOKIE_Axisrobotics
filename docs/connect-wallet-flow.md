# Luong connect wallet Axis -> OKX

Tai lieu nay ghi lai luong `connect wallet` hien dang duoc script su dung trong `scripts/get-axis-cookies-batch.mjs`.

## Khi nao luong nay chay

- Diem vao chinh la `getCookieResultWithWalletFlow(...)`.
- Luong nay chi duoc dung trong che do mac dinh khi script chua doc du `privy-session`, `privy-token`, va `axis_session`.
- Neu dang chay `--get-cookie-only` thi script chi doc cookie va bo qua toan bo phan unlock/connect wallet.

## Tong quan nhanh

1. Thu doc cookie ngay tu session hien tai.
2. Neu cookie da du thi dung.
3. Neu Axis dang hien vi da connect wallet nhung cookie chua du thi script disconnect wallet, clear cookie cu, va mo lai login page.
4. Script lay `wallet flow lock` de dam bao popup OKX chi duoc xu ly tung profile mot.
5. Script mo trang home cua extension OKX va unlock wallet neu can.
6. Script quay lai tab Axis, dua ve dung login page, bam `Continue with Wallet`.
7. Script doi chooser cua Privy san sang. Neu chooser rong hoac mo loi thi thu recovery ngay tren cung trang truoc khi reload.
8. Script uu tien bam `Last used`. Neu `Last used` khong mo popup OKX va khong tao cookie thi mo lai chooser va fallback sang dong `OKX Wallet`.
9. Neu ca mot cycle `login -> chooser -> provider` van khong mo duoc popup OKX, script reset ve login page va thu lai them mot cycle nua.
10. Script doi popup hoac tab OKX action, roi xu ly cac nut `Connect`, `Confirm`, hoac man hinh signature request theo tung vong.
11. Sau khi popup xong, script quay lai pha doi cookie va reload neu can den khi du bo auth cookie.

## Diem vao va nhanh recovery

### 1. `getCookieResultWithWalletFlow(...)`

- Ham nay thu `tryGetRequiredCookies(...)` truoc.
- Neu cookie da co du bo 3 gia tri thi tra ve ngay.
- Neu cookie chua du, script kiem tra trang Axis bang `waitForAxisConnectedWalletBeforeLogin(...)`.

### 2. Neu Axis dang hien wallet da connect

- Script coi day la session dang lech trang thai: wallet van connect nhung cookie auth khong day du.
- `recoverAxisSessionFromConnectedWallet(...)` se:
  - goi `disconnectWalletOnAxis(...)`
  - goi `clearRequiredCookiesFromCurrentSession(...)`
  - goi `ensureAxisLoginPage(...)` de dua lai ve man login
- Sau do script chay lai `runAxisWalletConnectFlow(..., true)` de ep login lai tu dau.

## Luong chi tiet theo ham

### B1. Serialize popup flow voi `withWalletFlowLock(...)`

- Moi profile deu di qua `runAxisWalletConnectFlow(...)`.
- Ben trong ham nay, script lay lock chung `WALLET_FLOW_LOCK`.
- Muc dich la du `--concurrency > 1`, popup OKX van duoc xu ly lan luot de tranh missed click.

### B2. Unlock OKX voi `ensureOkxUnlocked(...)`

- Script mo `OKX_EXTENSION_HOME_URL` trong mot tab moi.
- ID extension mac dinh co the duoc override bang `OKX_EXTENSION_ID`, `--okx-extension-id`, hoac prompt interactive.
- Neu thay `Account 01` thi OKX da unlock san.
- Neu chua unlock:
  - doi o password hien ra
  - lay password tu `OKX_PASSWORD` hoac prompt
  - fill password
  - bam `Unlock`
  - neu co nut `Cancel` thi dong bot
- Khi da thay `Account 01`, OKX duoc coi la san sang.
- Sau buoc nay `runAxisWalletConnectFlow(...)` dong tab home cua extension de quay lai tab Axis.

### B3. Dua Axis ve dung login page voi `ensureAxisLoginPage(...)`

- Neu nut `Continue with Wallet` da hien san thi bo qua.
- Neu chua co:
  - mo home route cua Axis
  - thu bam nut `Log in` tren home
  - neu van chua vao duoc login thi fallback sang URL `/login`
- Muc tieu cua buoc nay la dam bao tab Axis dang dung o man co nut `Continue with Wallet`.
- Moi lan script mo truc tiep `/login` bang `openAxisLoginPage(...)`, no se doi them cho nut `Continue with Wallet` san sang truoc khi sang buoc tiep theo.

### B4. Mo wallet chooser voi `openAxisWalletChooserWithReloads(...)`

- Script bam `Continue with Wallet`.
- Sau do doi `waitForAxisWalletChooserReady(...)`.
- `getAxisWalletChooserState(...)` se kiem tra:
  - chooser da co provider chua
  - dialog Privy co dang mo nhung rong khong
  - `#privy-modal-content` co bi `0px` khong
- Neu dialog mo nhung noi dung rong:
  - script goi `dismissAxisWalletDialogIfPresent(...)`
  - bam lai `Continue with Wallet` ngay tren cung trang
- Neu van loi, script reload login page va thu lai.

### B5. Chon provider voi `clickAxisPreferredWalletProvider(...)`

- Script doi cho thay `Last used` hoac `OKX Wallet`.
- Thu tu uu tien:
  1. `Last used`
  2. `OKX Wallet`
- Khi bam provider, script dung `clickAxisWalletProviderAndDetectResult(...)` de phat hien ket qua som:
  - popup OKX moi vua mo
  - tab OKX cu dang san sanh dong
  - cookie da xuat hien ngay
  - Axis da hien nut wallet connected ma khong can popup
- Neu `Last used` khong tao ra bat ky dau hieu nao o tren:
  - script dong chooser hien tai
  - mo lai chooser
  - fallback sang dong `OKX Wallet`
- Neu `OKX Wallet` van chua mo popup:
  - script tiep tuc reopen chooser va thu lai `OKX Wallet`
  - hien tai script cho phep toi da 3 lan thu `OKX Wallet` sau khi `Last used` that bai
  - muc dich la cover case popup OKX chi xuat hien o lan bam thu 3 hoac thu 4

### B5b. Retry ca cycle connect neu van chua thay popup

- `connectWalletOnAxis(...)` khong fail ngay neu ca chooser va provider trong mot cycle van chua mo OKX.
- Script se:
  - log lai loi pre-popup
  - dong dialog neu con mo
  - quay ve `/login`
  - chay lai mot cycle `Continue with Wallet -> chooser -> provider`
- Hien tai script cho phep toi da 2 cycle connect day du truoc khi fail han.

### B6. Doi trang action cua OKX voi `waitForOkxActionPage(...)`

- Sau khi chon provider, script uu tien popup page vua mo.
- Neu khong co popup moi, script van tim tab OKX moi nhat trong context.
- Trang OKX duoc coi la da vao dung stage khi thay mot trong cac dau hieu:
  - `Connect`
  - `Confirm`
  - `Connected`
  - man hinh `Signature request`

### B7. Xu ly popup OKX theo tung vong voi `runOkxActionRound(...)`

- Moi vong script dua tab OKX len truoc roi doc cac action dang visible.
- Thu tu xu ly:
  1. Neu da thay `Connected` thi dung.
  2. Neu thay `Confirm` thi bam `Confirm`.
  3. Neu thay `Signature request` thi doi den khi co `Confirm` hoac da `Connected`, roi xu ly tiep.
  4. Neu thay `Connect` thi bam `Connect`.
  5. Neu khong thay gi thi dung vong popup va chuyen sang doi cookie.
- Sau moi vong co action, script goi `waitForOptionalOkxStage(...)` de xem co popup/follow-up action tiep theo hay khong.
- So vong toi da duoc gioi han boi `MAX_OKX_ACTION_ROUNDS`.

### B8. Ket thuc popup va quay lai doi cookie

- Sau khi xong popup, script `shortPause(OKX_POST_ACTION_SETTLE_MS)`.
- Neu khong bat `--keep-open` thi dong tab action OKX.
- `runAxisWalletConnectFlow(...)` ket thuc va nhuong lai cho pha doi cookie.

### B9. Doi cookie voi `waitForCookiesWithReloads(...)`

- Sau connect flow, `getCookieResultWithWalletFlow(...)` moi bat dau doi cookie.
- Script tiep tuc poll cookie va reload trang Axis neu can.
- Neu chi thay `privy-session` va `privy-token` ma chua co `axis_session`:
  - script ghi auth diagnostics cho trang thai partial cookie
  - van tiep tuc doi va reload, khong duoc export thanh success
  - day la case da gap live o `profile 13`, trong do `axis_session` chi xuat hien sau mot lan reload tiep theo
- Ket qua chi duoc coi la `success` khi du ca 3 cookie:
  - `privy-session`
  - `privy-token`
  - `axis_session`

## Khi nao nen dung retry tool

- Neu batch fail o buoc attach browser voi loi kieu `connect ECONNREFUSED 127.0.0.1:<port>`:
  - day co the la loi GPM/CDP thoang qua, chua chac la loi connect wallet
  - uu tien chay `.\retry-axis-cookies.cmd` truoc khi sua logic wallet
- Retry tool se tu lay `axis-cookies.errors.json` moi nhat trong thu muc run gan nhat.

## Cac nhanh hanh vi quan trong

### Empty Privy dialog

- Day la case dialog mo ra nhung khong co danh sach vi.
- Script khong reload ngay lap tuc.
- Script uu tien dong dialog va bam lai `Continue with Wallet` tren cung trang truoc.

### `Last used` mo popup tre

- Sau khi bam `Last used`, script khong ket luan fail ngay.
- Neu Axis nhay tam thoi ve login screen, script van doi them trong `clickAxisWalletProviderAndDetectResult(...)` de bat popup OKX den tre.

### Khong can popup OKX

- Trong mot so case, bam provider co the lam:
  - cookie xuat hien ngay
  - Axis hien connected wallet ngay
- Luc do script bo qua pha popup action.

### Wallet da connect nhung cookie thieu

- Day la nhanh recovery quan trong nhat.
- Script chu dong disconnect, clear cookie cu, roi moi login/connect lai.
- Muc dich la tranh xuat cookie dang lech session va ghi nhan false success.

## Thu tu UI thuc te tren man hinh

1. OKX extension home cua ID dang cau hinh.
2. Unlock neu can.
3. Quay lai Axis.
4. Home route -> `Log in` neu co.
5. Fallback `/login` neu can.
6. `Continue with Wallet`.
7. `Last used` hoac `OKX Wallet`.
8. Popup/tab OKX.
9. `Connect` / `Confirm` / signature confirm.
10. Quay lai Axis va doi du cookie auth.

## Ham nen xem khi debug

- `getCookieResultWithWalletFlow(...)`
- `recoverAxisSessionFromConnectedWallet(...)`
- `runAxisWalletConnectFlow(...)`
- `ensureOkxUnlocked(...)`
- `ensureAxisLoginPage(...)`
- `openAxisWalletChooserWithReloads(...)`
- `clickAxisPreferredWalletProvider(...)`
- `clickAxisWalletProviderAndDetectResult(...)`
- `waitForOkxActionPage(...)`
- `runOkxActionRound(...)`
- `waitForCookiesWithReloads(...)`

## Log can doc khi loi

- Log wallet chi tiet duoc ghi vao `axis-cookies.log` trong thu muc run theo timestamp.
- Neu flow bi treo hoac fail, uu tien xem:
  - chooser cua Axis co rong khong
  - script dang dung o `Last used` hay fallback `OKX Wallet`
  - popup OKX co vao `Connect`, `Confirm`, hay `Signature request`
  - sau popup da co du 3 cookie hay chua
