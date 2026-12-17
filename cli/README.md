# SGI versi terminal

Idle game Steam dari terminal, tanpa app desktop dan tanpa Steam client. Script ini menjalankan
`SteamUtility agent`, daemon SteamKit2 yang sama dengan yang dipakai app desktop untuk login
"Steam sign-in", lalu:

1. membaca daftar App ID (dan username/password kalau login dengan password) dari config lokal,
2. login dengan salah satu cara: password + kode Steam Guard, password + persetujuan di app
   Steam Mobile, atau scan kode QR yang tampil di terminal,
3. menyimpan token login supaya run berikutnya tidak minta Steam Guard lagi,
4. idle game yang dipilih sampai kamu menekan Ctrl+C.

Satu akun, maksimal 32 game sekaligus (batas dari Steam).

## Persiapan

Butuh Node.js 20 atau lebih baru dan .NET SDK 8 atau lebih baru (hanya untuk build SteamUtility).

**1. Build SteamUtility** (sekali saja, ulangi kalau kode di `libs/SteamUtility` berubah):

```bash
node scripts/build-libs.mjs
```

Hasilnya ada di `src-tauri/libs/SteamUtility`, dan script otomatis memakainya. Kalau binary-mu ada
di tempat lain, isi `steamUtilityPath` di config atau set env `SGI_STEAMUTILITY_PATH`.

**2. Buat config** di luar folder repo:

```bash
mkdir -p ~/.config/sgi-cli
cp cli/config.example.json ~/.config/sgi-cli/config.json
chmod 600 ~/.config/sgi-cli/config.json
```

Lalu edit isinya:

| Kunci              | Wajib   | Keterangan                                                                  |
| ------------------ | ------- | --------------------------------------------------------------------------- |
| `appIds`           | ya\*    | Daftar App ID yang di-idle, misalnya `[570, 440]`                           |
| `loginMethod`      | tidak   | `"password"` (default) atau `"qr"`. Lihat [Cara login](#cara-login)         |
| `username`         | ya\*\*  | Username login Steam                                                        |
| `password`         | tidak   | Kalau dikosongkan, password ditanyakan (tanpa tampil di layar) saat perlu  |
| `steamGuard`       | tidak   | `"app"` (default) atau `"code"`. Hanya untuk login dengan password          |
| `steamUtilityPath` | tidak   | Lokasi binary SteamUtility kalau bukan hasil build repo ini                 |

\* Bisa diganti sekali jalan dengan `--apps 570,440`.
\*\* Hanya untuk `loginMethod` `"password"`. Untuk QR, cukup `appIds`, contohnya
`{ "loginMethod": "qr", "appIds": [570, 440] }`.

**3. Cari App ID** game di akunmu:

```bash
node cli/sgi-cli.mjs --games
```

**4. Jalankan:**

```bash
node cli/sgi-cli.mjs
```

Contoh tampilan run pertama:

```
[12:00:01] Masuk sebagai username_steam_kamu...
Kode Steam Guard dari app Steam Mobile: AB12C
[12:00:09] Berhasil masuk. Token login disimpan di /Users/kamu/.config/sgi-cli/session.json
[12:00:09] Mulai idle. Tekan Ctrl+C untuk berhenti.
[12:00:09] Sedang idle 2 game: 570, 440
[12:00:11]   570: Dota 2
[12:00:11]   440: Team Fortress 2
```

Supaya tetap jalan setelah terminal ditutup, jalankan di dalam `tmux` atau `screen`.

## Opsi

```
-c, --config <path>   File config (default ~/.config/sgi-cli/config.json, atau env SGI_CLI_CONFIG)
-a, --apps <ids>      App ID dipisah koma, menggantikan "appIds" di config
-g, --games           Tampilkan daftar game di akun lalu keluar
    --qr              Login dengan scan kode QR (sama dengan "loginMethod": "qr")
    --code            Selalu minta kode Steam Guard (sama dengan "steamGuard": "code")
    --forget-session  Hapus token login tersimpan
-v, --verbose         Tampilkan log SteamUtility
-h, --help            Bantuan
```

## Cara login

Ada tiga cara. Apa pun caranya, login hanya perlu dilakukan sekali: token disimpan di
`session.json`, dan run berikutnya langsung masuk tanpa password dan tanpa Steam Guard selama Steam
masih menerima token itu. Kalau token ditolak, script otomatis login ulang dengan cara yang dipilih.

**1. Password + persetujuan di app** (default, `"steamGuard": "app"`). Kalau akunmu memakai Steam
Mobile Authenticator, Steam menawarkan persetujuan lewat app, dan script menunggu sampai kamu
menekan Approve di HP (maksimal 5 menit). Ini cara yang sama dengan app desktop. Akun dengan Steam
Guard lewat email tetap diminta kode dari email.

**2. Password + kode Steam Guard** (`"steamGuard": "code"` atau `--code`). Script selalu meminta
kode 5 karakter dari app Steam Mobile (atau dari email), tidak pernah meminta persetujuan. Kalau
kodenya salah atau sudah kedaluwarsa, script menanyakan lagi.

Mode ini butuh SteamUtility yang di-build dari repo ini setelah opsi itu ditambahkan
(`node scripts/build-libs.mjs`). SteamUtility versi lama mengabaikan permintaan kode dan tetap
meminta persetujuan di app; script akan memberi tahu kalau itu terjadi.

**3. Scan kode QR** (`"loginMethod": "qr"` atau `--qr`). Tanpa username dan password sama sekali.
Script menampilkan kode QR di terminal. Buka app Steam Mobile, masuk ke menu Steam Guard, ketuk
ikon scan QR, arahkan ke layar, lalu setujui. Steam memperbarui kodenya berkala, dan kode di
terminal ikut diganti. Kalau kode kedaluwarsa sebelum di-scan, tekan Enter untuk kode baru.
Terminal perlu lebar minimal sekitar 45 kolom supaya kodenya tidak terpotong.

## Keamanan

- `config.json` dan `session.json` hanya ada di komputermu. Defaultnya di `~/.config/sgi-cli/`,
  di luar repo. `session.json` dibuat dengan izin `600`, dan script memperingatkan kalau
  `config.json` yang berisi password bisa dibaca user lain.
- Token di `session.json` memberi akses login ke akunmu, jadi jaga seperti password. Hapus dengan
  `node cli/sgi-cli.mjs --forget-session`.
- Setelah login pertama berhasil, kamu boleh menghapus `password` dari config. Password hanya
  ditanyakan lagi kalau token sudah tidak berlaku.
- Paling aman: login dengan QR. Password tidak pernah disimpan atau diketik sama sekali.
- Password dikirim ke SteamUtility lewat pipe lokal dan tidak pernah ditulis ke layar atau log.

## Batasan

- Satu akun per config. Login beberapa akun sekaligus adalah fitur SGI Pro, jadi versi ini tidak
  menyediakannya. Teks status custom juga tidak ada, karena itu juga fitur Pro.
- Game Game Coordinator (CS2, Dota 2, TF2, L4D2, Portal 2) tidak bertambah jam mainnya di mode
  ini, sama seperti di app desktop.
- Jangan login akun yang sama di app desktop SGI (mode Steam sign-in) sambil script ini jalan.
  Steam akan mengganti sesinya dan script berhenti dengan pesan "login di tempat lain".
- Kalau kamu main game di perangkat lain dengan akun yang sama, idle dijeda otomatis dan lanjut
  sendiri sekitar satu menit setelah game itu ditutup.
- Card farming, achievement unlocker, auto idle, dan klaim game gratis hanya ada di app desktop.

## Tes

```bash
node --test "cli/test/*.test.mjs"
```

Tes memakai `cli/test/fake-agent.mjs`, tiruan SteamUtility dengan protokol yang sama, jadi tidak
butuh akun Steam atau .NET. Kode QR dibuat oleh `cli/lib/qr.mjs` tanpa dependensi; hasilnya sudah
dicek terbaca oleh pembaca QR sungguhan (CoreImage di macOS), dan tes mengunci output itu.
