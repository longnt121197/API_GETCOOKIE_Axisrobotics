# Luong login/connect + sign task

Chay mot lenh de chuan bi session Axis cho tung profile, sau do sign task trong `Portfolio -> History`:

```powershell
.\run-axis-login-and-sign.cmd
```

## Stage 1: kiem tra va khoi phuc session

- Chay dung luong `get-axis-cookies-batch.mjs` hien tai.
- Neu profile da co du `privy-session`, `privy-token`, va `axis_session`, script giu nguyen session.
- Neu thieu session, script unlock OKX khi can, mo login Axis, chon wallet, xu ly popup ket noi, va doi du cookie.
- Moi profile duoc dong sau khi xu ly de tranh mo qua nhieu profile cung luc. Session da tao van duoc luu trong profile GPM.

## Stage 2: sign task

- Mo lai cung danh sach profile.
- Vao `Portfolio -> History`.
- Bo qua task da `Signed` va sign tat ca task con lai tren moi page.
- Giu nguyen retry, insufficient-gas detection, JSON va log cua luong sign hien tai.

Neu stage chuan bi session gap loi fatal (vi du GPM local API khong chay), stage sign se khong bat dau. Loi rieng cua mot profile van duoc ghi vao output cookie; stage sign tiep tuc cung dai profile de cac profile da san sang van co the hoan tat.

## Config

Launcher tu dong doc `axis-cookies.env`. Cac gia tri dung chung gom:

- `AXIS_INTERACTIVE`
- `AXIS_START_INDEX` / `AXIS_END_INDEX`, hoac `AXIS_LIMIT`
- `AXIS_CONCURRENCY`
- `OKX_EXTENSION_ID`
- `OKX_PASSWORD`

CLI van uu tien hon ENV. Vi du:

```powershell
.\run-axis-login-and-sign.cmd --start-index 1 --end-index 20 --concurrency 2
```

Dung `--help` de xem them tuy chon output va timeout rieng cho hai stage.
