<p align="center">
  <img src="assets/icon.png" width="96" alt="PocketDesk ikonu" />
</p>

<h1 align="center">PocketDesk</h1>

<p align="center">
  <b>Siyirmədə qalan köhnə telefonunu kompüter üçün idarəetmə panelinə çevir.</b><br/>
  Qısayol düymələri · touchpad və klaviatura · canlı PC göstəriciləri · clipboard və fayl ötürmə<br/>
  Windows · macOS · Linux &nbsp;|&nbsp; Android · iPhone — telefona heç nə quraşdırmaq lazım deyil.
</p>

<p align="center"><a href="README.md">🇬🇧 English</a></p>

---

## İmkanlar

| | |
|---|---|
| 🎛️ **Deck** | Stream Deck tipli düymələr: klaviatura qısayolları, mətn yazmaq, sayt açmaq, proqram/fayl açmaq, media düymələri. Düymələri birbaşa telefondan əlavə edir, dəyişir, rəngləyir və yerini dəyişirsən. |
| 🖱️ **Touchpad** | Bir barmaqla hərəkət, toxunuşla klik, iki barmaqla toxunuş — sağ klik, iki barmaqla scroll, iki dəfə toxunub saxlamaqla sürükləmək. Esc/Tab/oxlar/Win/⌘ düymələri olan klaviatura. |
| 📈 **Stats** | Canlı CPU (tarixçə ilə), RAM, GPU, temperatur, disk, şəbəkə sürəti, batareya və uptime. |
| 🔁 **Transfer** | PC clipboard-unu telefona köçür, telefondan mətni PC clipboard-una göndər (və ya birbaşa yazdır), şəkil/faylları PC-yə yüklə, PC-nin paylaşdığı faylları yüklə. |
| 🔒 **Məxfi** | Hər şey sənin Wi-Fi şəbəkəndə qalır. Hesab, bulud, izləmə yoxdur. Hər telefon QR koddakı gizli açarla qoşulur. |

## Başlamaq

1. **[Releases](https://github.com/saidmuradkhan/pocketdesk/releases)** bölməsindən kompüterin üçün installer-i yüklə və quraşdır.
2. PocketDesk QR kodlu pəncərə açır (həmçinin tray / menu bar-da işləyir).
3. Telefonun kamerası ilə QR kodu oxut. Hazırdır.
4. İstəsən, telefon brauzerində **Ana ekrana əlavə et** seç — app kimi açılacaq.

> **Windows:** soruşanda firewall-da icazə ver (Private networks).
> **macOS:** **Accessibility** icazəsi ver (System Settings → Privacy & Security). App hələ imzalanmayıb: ilk dəfə sağ klik → **Open**.

## İnkişaf

Node.js 20+ lazımdır.

```bash
npm install
npm start          # desktop app-i yığ və işə sal
npm run dev:web    # telefon interfeysini canlı yenilənmə ilə aç
npm run dist       # installer-ləri release/ qovluğuna yığ
```

## Təhlükəsizlik

- Server yalnız app açıq olanda lokal şəbəkədə işləyir. Hər sorğu pairing açarı tələb edir;
  desktop pəncərəsindəki **New pairing code** bütün telefonları ayırır.
- Trafik lokal şəbəkədə adi HTTP-dir — etibar etdiyin şəbəkədə istifadə et (ev, kafe Wi-Fi-ı yox).
- Qoşulmuş telefon kompüterdə düymə basa və proqram aça bilir — QR kodu parol kimi qoru.

## Lisenziya

[MIT](LICENSE)
