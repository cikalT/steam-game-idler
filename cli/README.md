# SGI versi terminal

Idle game Steam langsung dari terminal. Tidak perlu app desktop SGI, tidak perlu Steam client
terbuka, dan tidak ada jendela apa pun: cukup satu perintah, lalu biarkan jalan sampai kamu
menekan Ctrl+C.

Di belakang layar, script ini memakai `SteamUtility agent`, daemon SteamKit2 yang sama dengan
yang dipakai app desktop untuk login "Steam sign-in". Jadi koneksi ke Steam, reconnect otomatis,
dan penanganan Steam Families semuanya memakai kode yang sudah teruji di app; versi terminal ini
hanya mengganti tampilannya.

> **Status:** sudah diuji dengan SteamUtility tiruan (36 tes otomatis) dan di terminal sungguhan
> untuk prompt, QR, dan Ctrl+C. Login ke akun Steam asli belum pernah dicoba, begitu juga build
> C# untuk opsi `steamGuard: "code"`. Kalau ada yang gagal, jalankan dengan `-v` dan simpan
> log-nya.

## Daftar isi

- [Cara kerja](#cara-kerja)
- [Kebutuhan](#kebutuhan)
- [Instalasi](#instalasi)
- [Isi config](#isi-config)
- [Cara login](#cara-login)
- [Pemakaian](#pemakaian)
- [Pesan selama idle](#pesan-selama-idle)
- [Menjalankan di background](#menjalankan-di-background)
- [File yang dibuat](#file-yang-dibuat)
- [Keamanan](#keamanan)
- [Batasan](#batasan)
- [Kalau ada masalah](#kalau-ada-masalah)
- [Update](#update)
- [Untuk pengembang](#untuk-pengembang)

## Cara kerja

```
sgi-cli.mjs  ──stdin/stdout (JSON per baris)──▶  SteamUtility agent  ──SteamKit2──▶  Steam
     │
     └── ~/.config/sgi-cli/  (config.json, session.json, cache/)
```

1. Script membaca `config.json`: game mana yang di-idle dan cara login.
2. Script menjalankan `SteamUtility agent` sebagai proses anak, lalu bicara dengannya lewat satu
   baris JSON per pesan.
3. Login pertama meminta Steam Guard (kode, persetujuan di app, atau scan QR). Setelah berhasil,
   Steam memberi *refresh token* yang disimpan di `session.json`.
4. Run berikutnya langsung masuk memakai token itu, tanpa password dan tanpa Steam Guard.
5. Script meminta Steam menandai akunmu sedang memainkan game-game di `appIds`, sehingga jam
   mainnya bertambah, lalu menunggu.
6. Ctrl+C menghentikan idle, logout dari Steam, dan menutup daemon dengan rapi.

## Kebutuhan

| Kebutuhan  | Versi                     | Untuk apa                                     |
| ---------- | ------------------------- | --------------------------------------------- |
| Node.js    | 20 atau lebih baru        | Menjalankan script                            |
| .NET SDK   | 8 atau lebih baru         | Build SteamUtility (sekali saja, bukan runtime) |
| Akun Steam | dengan Steam Guard aktif  | Steam Mobile atau email, keduanya didukung    |

Script ini tidak punya dependensi npm. Kamu tidak perlu `pnpm install` untuk memakainya; itu
hanya dibutuhkan kalau mau ikut mengubah kode repo, karena hook commit menjalankan Prettier.

Platform:

- **macOS Apple Silicon:** didukung, dan di sinilah script ini dikembangkan.
- **Linux x64:** seharusnya jalan, karena SteamUtility punya build `linux-x64`, tapi belum diuji.
- **macOS Intel:** `scripts/build-libs.mjs` hanya membuat build `osx-arm64`, jadi kamu perlu
  build manual dengan `-r osx-x64` lalu mengisi `steamUtilityPath`.
- **Windows:** CLI-nya seharusnya jalan, tapi belum diuji, dan tes otomatisnya tidak jalan di
  Windows.

## Instalasi

Semua perintah di bawah dijalankan dari folder repo. Kalau belum berada di branch-nya:

```bash
git checkout feat/terminal-cli
```

### 1. Install .NET SDK

macOS dengan Homebrew:

```bash
brew install --cask dotnet-sdk
```

Ubuntu atau Debian:

```bash
sudo apt-get install -y dotnet-sdk-8.0
```

Sistem lain: unduh installer dari https://dotnet.microsoft.com/download. Cek hasilnya:

```bash
dotnet --list-sdks
```

### 2. Build SteamUtility

```bash
node scripts/build-libs.mjs
```

Build pertama bisa makan beberapa menit karena .NET mengunduh paket SteamKit2. Hasilnya ada di
`src-tauri/libs/SteamUtility`, dan CLI otomatis mencarinya di sana. Cek apakah file-nya ada:

```bash
ls -l src-tauri/libs/SteamUtility
```

Kalau binary-mu ada di tempat lain (misalnya hasil build manual), isi `steamUtilityPath` di config
atau set env `SGI_STEAMUTILITY_PATH`.

### 3. Buat config

Config disimpan di luar repo, supaya password tidak mungkin ikut ter-commit:

```bash
mkdir -p ~/.config/sgi-cli && cp cli/config.example.json ~/.config/sgi-cli/config.json && chmod 600 ~/.config/sgi-cli/config.json
```

Lalu buka `~/.config/sgi-cli/config.json` dengan editor apa saja dan isi sesuai
[Isi config](#isi-config).

### 4. Cari App ID game

App ID adalah angka di URL halaman toko Steam; misalnya `store.steampowered.com/app/570/`
berarti Dota 2 punya App ID 570. Cara yang lebih cepat: login sekali, lalu tampilkan semua game
di akunmu.

```bash
node cli/sgi-cli.mjs --games
```

Hasilnya diurutkan dari jam main terbanyak:

```
  App ID   Jam main  Nama
     570     10.0 j  Dota 2
     440      0.5 j  Team Fortress 2
```

Masukkan App ID yang kamu mau ke `appIds` di config.

### 5. Jalankan

```bash
node cli/sgi-cli.mjs
```

Atau lewat alias pnpm (argumen tambahan diteruskan apa adanya):

```bash
pnpm cli
```

## Isi config

| Kunci              | Wajib       | Default      | Keterangan                                                       |
| ------------------ | ----------- | ------------ | ---------------------------------------------------------------- |
| `appIds`           | ya          |              | Daftar App ID, maksimal 32. Contoh `[570, 440]`                  |
| `loginMethod`      | tidak       | `"password"` | `"password"` atau `"qr"`                                         |
| `username`         | untuk password |           | Username login Steam (bukan nama profil)                         |
| `password`         | tidak       |              | Kalau kosong, ditanyakan saat perlu tanpa tampil di layar        |
| `steamGuard`       | tidak       | `"app"`      | `"app"` atau `"code"`, hanya berlaku untuk login password       |
| `steamUtilityPath` | tidak       |              | Lokasi binary SteamUtility. Relatif terhadap folder config, `~` boleh |

`appIds` bisa diganti untuk sekali jalan dengan `--apps 570,440`, dan `loginMethod`/`steamGuard`
dengan `--qr`/`--code`.

Contoh untuk tiap cara login:

Login dengan QR. Tidak ada password di file sama sekali, dan ini yang paling aman:

```json
{
  "loginMethod": "qr",
  "appIds": [570, 440]
}
```

Login dengan password, persetujuan lewat app Steam Mobile:

```json
{
  "username": "username_steam_kamu",
  "password": "password_steam_kamu",
  "appIds": [570, 440]
}
```

Login dengan password, selalu minta kode Steam Guard, password ditanyakan di terminal:

```json
{
  "username": "username_steam_kamu",
  "steamGuard": "code",
  "appIds": [570, 440]
}
```

### Di mana config dicari

Urutannya, dari yang paling menang:

1. `--config <path>` di command line
2. env `SGI_CLI_CONFIG`
3. `$XDG_CONFIG_HOME/sgi-cli/config.json`, kalau `XDG_CONFIG_HOME` di-set
4. `~/.config/sgi-cli/config.json`

`session.json` dan folder `cache/` selalu dibuat di folder yang sama dengan config-nya. Artinya,
kamu bisa punya beberapa folder config untuk beberapa akun dan memilihnya dengan `--config`,
asalkan dijalankan bergantian, tidak bersamaan.

## Cara login

Apa pun caranya, Steam Guard hanya diminta sekali. Setelah itu token di `session.json` dipakai
terus sampai Steam menolaknya (misalnya setelah kamu ganti password). Kalau token ditolak,
script otomatis login ulang dengan cara yang kamu pilih, tanpa perlu menghapus apa pun.

### Password + persetujuan di app (default)

Untuk akun dengan Steam Mobile Authenticator, Steam menawarkan persetujuan lewat notifikasi di
HP. Script menunggu sampai kamu menekan Approve, paling lama 5 menit.

```
[12:00:01] Masuk sebagai username_steam_kamu...
[12:00:03] Buka app Steam Mobile dan setujui permintaan login ini. Menunggu...
[12:00:15] Berhasil masuk sebagai username_steam_kamu. Token login disimpan di /Users/kamu/.config/sgi-cli/session.json
```

Akun yang Steam Guard-nya lewat email tetap diminta kode dari email:

```
Kode Steam Guard dari email (gmail.com): F4K3X
```

### Password + selalu minta kode

Set `"steamGuard": "code"` di config atau tambahkan `--code`. Script tidak pernah meminta
persetujuan dan selalu menanyakan kode 5 karakter dari app Steam Mobile (atau dari email).
Huruf kecil tidak masalah karena script mengubahnya jadi huruf besar. Kalau kodenya salah atau
sudah berganti, script menanyakan lagi.

```
[12:00:01] Masuk sebagai username_steam_kamu...
Kode Steam Guard dari app Steam Mobile: f4k3x
[12:00:09] Berhasil masuk sebagai username_steam_kamu. Token login disimpan di ...
```

Opsi ini butuh SteamUtility yang di-build dari branch ini, karena daemon-nya perlu flag
`preferGuardCode` yang baru ditambahkan. SteamUtility versi lama mengabaikan flag itu dan tetap
meminta persetujuan; script memberi tahu kalau itu yang terjadi, dan langkah 2 di
[Instalasi](#2-build-steamutility) memperbaikinya.

### Scan QR

Set `"loginMethod": "qr"` atau tambahkan `--qr`. Username dan password tidak dipakai sama sekali.

1. Script menampilkan kode QR hitam-putih di terminal, plus link-nya di bawah.
2. Di HP, buka app Steam Mobile, masuk ke menu Steam Guard, lalu ketuk ikon scan QR.
3. Arahkan kamera ke layar, lalu setujui login di HP.

Steam mengganti kodenya secara berkala selama menunggu, dan kode di terminal ikut diganti di
tempat yang sama. Kalau kodenya kedaluwarsa sebelum di-scan, script bertanya dulu sebelum meminta
kode baru:

```
[12:03:10] Kode QR kedaluwarsa sebelum di-scan.
Tekan Enter untuk kode QR baru, atau Ctrl+C untuk batal.
```

Script sengaja tidak meminta kode baru otomatis; kalau terminal ditinggal, ia tidak akan terus
membuka percobaan login ke Steam dan memicu rate limit.

Kalau config punya `username` dan yang kamu scan ternyata akun lain, script tetap login dengan
akun hasil scan dan menampilkan catatan.

## Pemakaian

| Perintah                                      | Hasil                                                       |
| --------------------------------------------- | ----------------------------------------------------------- |
| `node cli/sgi-cli.mjs`                        | Login lalu idle game di config sampai Ctrl+C                |
| `node cli/sgi-cli.mjs --qr`                   | Sama, tapi login dengan scan QR                             |
| `node cli/sgi-cli.mjs --code`                 | Sama, tapi selalu minta kode Steam Guard                    |
| `node cli/sgi-cli.mjs --apps 730,570`         | Idle game ini saja, tanpa mengubah config                   |
| `node cli/sgi-cli.mjs --games`                | Tampilkan game di akun beserta App ID, lalu keluar          |
| `node cli/sgi-cli.mjs --forget-session`       | Hapus token tersimpan                                       |
| `node cli/sgi-cli.mjs -c ~/akun2/config.json` | Pakai config lain                                           |
| `node cli/sgi-cli.mjs -v`                     | Tampilkan juga log SteamUtility                             |
| `node cli/sgi-cli.mjs --help`                 | Bantuan singkat                                             |

Opsi bisa digabung, misalnya `node cli/sgi-cli.mjs --qr --apps 570 -v`.

### Environment variable

| Variabel                 | Fungsi                                                                 |
| ------------------------ | ---------------------------------------------------------------------- |
| `SGI_CLI_CONFIG`         | Lokasi config, kalau tidak memakai `--config`                          |
| `SGI_STEAMUTILITY_PATH`  | Lokasi binary SteamUtility; menang atas `steamUtilityPath` di config   |
| `XDG_CONFIG_HOME`        | Folder dasar untuk config default                                      |
| `STEAMUTILITY_LOG_LEVEL` | Level log daemon: `Trace`, `Debug`, `Info` (default), `Warn`, `Error`  |

Contoh untuk log paling lengkap saat mencari masalah:

```bash
STEAMUTILITY_LOG_LEVEL=Debug node cli/sgi-cli.mjs -v
```

### Berhenti dan kode keluar

Tekan Ctrl+C sekali, dan script menghentikan idle, logout, lalu keluar. Biasanya butuh sedetik
atau dua. Ctrl+C kedua langsung mematikan semuanya tanpa menunggu.

| Kode | Arti                                                                |
| ---- | ------------------------------------------------------------------- |
| 0    | Berhenti normal (Ctrl+C atau `kill` saat idle), atau `--games` selesai |
| 1    | Error: config salah, login gagal, sesi digantikan, daemon mati      |
| 2    | Opsi command line tidak dikenal                                     |
| 130  | Dibatalkan dengan Ctrl+C sebelum idle dimulai                       |
| 143  | Dihentikan dengan `kill` sebelum idle dimulai                       |

## Pesan selama idle

```
[12:00:09] Mulai idle. Tekan Ctrl+C untuk berhenti.
[12:00:09] Sedang idle 2 game: 570, 440
[12:00:11]   570: Dota 2
[12:00:11]   440: Team Fortress 2
```

Baris dengan nama game muncul beberapa detik kemudian, setelah script mencocokkan App ID dengan
library akunmu. Pesan lain yang mungkin muncul:

| Pesan                                                       | Artinya                                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `570: tidak ditemukan di library akun ini`                  | App ID salah atau game itu bukan milikmu. Steam mengabaikannya; cek dengan `--games`                    |
| `Koneksi ke Steam terputus, menyambung ulang...`            | Internet atau server Steam putus sebentar. Daemon menyambung ulang sendiri dan idle lanjut otomatis     |
| `Tersambung kembali ke Steam.`                              | Sudah pulih                                                                                             |
| `Idle dijeda: akun ini sedang memainkan game ...`           | Kamu main game di perangkat lain dengan akun yang sama. Idle lanjut sekitar semenit setelah game itu ditutup |
| `Ditahan Steam Families (sedang dimainkan anggota lain)`    | Game pinjaman dari Steam Families sedang dipakai anggota keluarga. Lanjut sendiri setelah mereka selesai |
| `Akun ini login di tempat lain dan sesi ini digantikan`     | Ada client lain yang mengambil alih sesi, misalnya app desktop SGI. Script berhenti dengan kode 1      |
| `Steam menolak sesi ini (...)`                              | Token tidak berlaku lagi (ganti password, akun dikunci). Token dihapus; jalankan ulang untuk login     |
| `Terputus dari Steam dan tidak bisa menyambung ulang.`      | Koneksi hilang dan daemon menyerah. Jalankan ulang                                                       |

## Menjalankan di background

Cara termudah adalah `tmux`, karena kamu masih bisa kembali melihat output-nya:

```bash
tmux new -s sgi
```

Jalankan `node cli/sgi-cli.mjs` di dalamnya, lalu tekan Ctrl+B kemudian D untuk keluar tanpa
menghentikannya. Untuk kembali:

```bash
tmux attach -t sgi
```

Tanpa tmux, pakai `nohup`. Lakukan ini **setelah** login pertama berhasil secara interaktif,
karena proses di background tidak bisa menanyakan kode Steam Guard:

```bash
nohup node cli/sgi-cli.mjs < /dev/null > ~/sgi-cli.log 2>&1 & echo $! > ~/sgi-cli.pid
```

Lihat log-nya:

```bash
tail -f ~/sgi-cli.log
```

Hentikan dengan rapi (idle dihentikan dan logout dulu, sama seperti Ctrl+C):

```bash
kill "$(cat ~/sgi-cli.pid)"
```

Kalau Steam menolak tokennya, entah saat start atau di tengah jalan, proses di background
berhenti karena tidak ada yang bisa menjawab Steam Guard (alasannya tercatat di log). Jalankan
sekali secara interaktif untuk login ulang, lalu ulangi `nohup`.

## File yang dibuat

| Lokasi                                   | Isi                                                              |
| ---------------------------------------- | ---------------------------------------------------------------- |
| `~/.config/sgi-cli/config.json`          | Config buatanmu                                                  |
| `~/.config/sgi-cli/session.json`         | Refresh token dari Steam, izin `600`                             |
| `~/.config/sgi-cli/cache/`               | Detail aplikasi yang diunduh daemon, supaya tidak diunduh ulang  |
| `src-tauri/libs/`                        | Hasil build SteamUtility (diabaikan git)                         |

SteamUtility juga menulis log-nya sendiri ke folder data .NET, yang di macOS dan Linux biasanya
`~/.config/com.zevnda.steam-game-idler/cache/steamutility.log`. Itu file yang sama dengan yang
dipakai app desktop SGI.

## Keamanan

- `config.json` dan `session.json` tidak pernah keluar dari komputermu. Lokasi default-nya ada di
  luar repo, jadi tidak bisa ikut ter-commit.
- `session.json` dibuat dengan izin `600`. Script juga memperingatkan kalau `config.json` yang
  berisi password bisa dibaca user lain di komputer yang sama, lengkap dengan perintah `chmod`
  untuk memperbaikinya.
- Anggap token di `session.json` sama berharganya dengan password, karena siapa pun yang
  memegangnya bisa login ke akunmu. Hapus dengan `--forget-session`, atau cabut semua sesi dari
  pengaturan keamanan akun Steam.
- Password dikirim ke SteamUtility lewat pipe lokal (base64, bukan enkripsi) dan tidak pernah
  ditulis ke layar maupun log.
- Setelah login pertama berhasil, `password` boleh dihapus dari config. Password hanya ditanyakan
  lagi kalau tokennya sudah tidak berlaku.
- Pilihan paling aman tetap login dengan QR, karena password tidak pernah diketik atau disimpan.

Di halaman Security & Devices akun Steam, login dari script ini muncul sebagai
"nama-komputer (Steam Game Idler)", sama seperti app desktop.

## Batasan

- **Satu akun per proses.** Login beberapa akun sekaligus adalah fitur SGI Pro, jadi versi ini
  tidak menyediakannya. Teks status custom ("Playing ...") juga tidak ada karena alasan yang sama.
- **Maksimal 32 game** sekaligus; itu batas dari Steam sendiri.
- **Game Game Coordinator** (CS2, Dota 2, TF2, L4D2, Portal 2) tidak bertambah jam mainnya di
  mode ini. Ini sama dengan app desktop dalam mode Steam sign-in.
- **Jangan login akun yang sama di app desktop SGI** (mode Steam sign-in) sambil script ini jalan.
  Steam akan mengganti sesinya, dan script berhenti.
- Card farming, achievement unlocker, auto idle, dan klaim game gratis hanya ada di app desktop.

## Kalau ada masalah

Langkah pertama hampir selalu sama: jalankan dengan `-v` (dan
`STEAMUTILITY_LOG_LEVEL=Debug` kalau perlu), lalu baca baris `[SteamUtility]` terakhir.

**`Config tidak ditemukan: ...`**
File config belum ada di lokasi yang dicari. Ikuti [langkah 3](#3-buat-config), atau tunjuk file
yang benar dengan `--config`.

**`SteamUtility belum di-build (...)`**
Jalankan `node scripts/build-libs.mjs` (butuh .NET SDK). Kalau build gagal, salin error-nya; ada
perubahan C# di branch ini yang belum pernah dicompile, jadi error di file `AuthFlow.cs`,
`DaemonHost.cs`, atau `IpcMessage.cs` kemungkinan besar berasal dari situ.

**`SteamUtility tidak ditemukan atau tidak bisa dijalankan: ...`**
Path di `steamUtilityPath` atau `SGI_STEAMUTILITY_PATH` salah, atau file-nya tidak punya izin
eksekusi. Perbaiki path-nya, atau jalankan `chmod +x` pada file itu.

**`Username atau password salah.`**
Steam tidak membedakan username salah dan password salah. Pastikan yang kamu isi adalah *username
login*, bukan nama profil yang tampil ke teman.

**`Terlalu banyak percobaan login. ...`**
Steam membatasi percobaan login dari IP-mu. Berhenti mencoba dulu dan tunggu; terus mencoba
justru memperpanjang blokirnya, dan blokir itu bisa ikut menghalangi Steam client biasa.

**`SteamUtility ini belum mendukung mode kode.`**
Binary-nya dibuat sebelum opsi `steamGuard: "code"` ada. Build ulang dengan
`node scripts/build-libs.mjs`.

**`Permintaan login ditolak di app Steam Mobile.`**
Seseorang (mungkin kamu) menekan Deny di HP. Jalankan ulang kalau itu tidak sengaja.

**Kode QR tidak terbaca kamera**
Perbesar jendela terminal atau ukuran font-nya, dan pastikan lebarnya minimal sekitar 45 kolom
supaya kode tidak terpotong. Kalau tetap gagal, salin URL di baris `Link kode QR:` ke generator
QR mana pun lalu scan dari sana.

**`SteamUtility berhenti tiba-tiba (kode ...)`**
Daemon crash. Jalankan ulang dengan `-v` untuk melihat penyebabnya; log lengkapnya juga ada di
`steamutility.log` (lihat [File yang dibuat](#file-yang-dibuat)).

**Jam main tidak bertambah**
Cek di `--games` bahwa App ID-nya benar dan muncul di library. Ingat bahwa game Game Coordinator
tidak terhitung di mode ini, dan Steam kadang baru memperbarui angka jam main di profil setelah
beberapa menit.

## Update

```bash
git pull
```

Kalau update menyentuh `libs/SteamUtility`, build ulang binary-nya. Script ini hanya build ulang
kalau sumber C#-nya memang lebih baru dari binary yang ada:

```bash
node scripts/ensure-libs-built.mjs
```

## Untuk pengembang

Struktur folder:

```
cli/
├── sgi-cli.mjs           program utama: argumen, alur login, idle, shutdown
├── config.example.json
├── lib/
│   ├── agent.mjs         proses SteamUtility, request/response per id, antrean event
│   ├── auth.mjs          login password + Steam Guard, login QR, login dengan token
│   ├── config.mjs        baca/validasi config, simpan token, cari binary SteamUtility
│   ├── prompt.mjs        pertanyaan di terminal (password tidak di-echo)
│   └── qr.mjs            encoder QR tanpa dependensi + render ke terminal
└── test/
    ├── fake-agent.mjs    tiruan SteamUtility dengan protokol yang sama
    ├── fixtures.mjs      nilai palsu bersama (password, token, path)
    └── *.test.mjs        tes unit dan end-to-end
```

Menjalankan tes (tanpa akun Steam dan tanpa .NET):

```bash
pnpm test:cli
```

Atau tanpa pnpm:

```bash
node --test "cli/test/*.test.mjs"
```

Tes end-to-end menjalankan `sgi-cli.mjs` sungguhan melawan `fake-agent.mjs`, lalu mengetik jawaban
ke prompt-nya seperti manusia. Perilaku tiruan itu diatur lewat env:

| Variabel          | Nilai                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------- |
| `FAKE_GUARD`      | `device` (default), `email`, `none`, `confirm`, `confirm-legacy`                        |
| `FAKE_QR`         | `ok` (default), `deny`, `expire-once`                                                   |
| `FAKE_AFTER_IDLE` | `elsewhere`: sesi digantikan setelah idle dimulai                                       |
| `FAKE_AGENT_LOG`  | File tempat semua request dicatat, satu baris JSON per request                           |

Protokol daemon didefinisikan di sisi C#: `libs/SteamUtility/Daemon/DaemonHost.cs` untuk daftar
perintah, `Daemon/Bot/AuthFlow.cs` untuk urutan event login. Baca keduanya sebelum mengubah
`agent.mjs` atau `auth.mjs`, dan perbarui `fake-agent.mjs` supaya tetap sama dengan aslinya.

Encoder QR di `lib/qr.mjs` diverifikasi dengan detector QR CoreImage di macOS untuk QR versi 1
sampai 26. `test/qr.test.mjs` mengunci output dua matriks yang sudah terbukti terbaca; kalau tes
itu gagal setelah kamu mengubah encoder, cek ulang hasilnya dengan pembaca QR sungguhan sebelum
memperbarui sidik jarinya.

Kode di repo ini memakai Elastic License 2.0. Versi terminal ini sengaja hanya menyediakan fitur
gratis; jangan menambahkan fitur Pro (multi akun, status custom, cookie otomatis) yang melewati
cek lisensi app.
