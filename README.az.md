<p align="center">
  <img src="assets/icon.png" width="96" alt="PocketDesk ikonu" />
</p>

<h1 align="center">PocketDesk</h1>

<p align="center">
  <b>Siyirmədə qalan köhnə telefonunu kompüter üçün idarəetmə panelinə çevir.</b><br/>
  Masa paneli · AI coding icazələri · qısayol düymələri · touchpad · ekran görüntüsü · canlı göstəricilər · fayl ötürmə · hər yerdən idarə<br/>
  Windows · macOS · Linux &nbsp;|&nbsp; Android app və ya istənilən telefon brauzeri (iPhone da)
</p>

<p align="center"><a href="README.md">🇬🇧 English</a></p>

---

## İmkanlar

| | |
|---|---|
| 🪟 **Masa paneli** | Masada dayanan telefon üçün swipe ilə dəyişən səhifələr: saat, hava, CPU / GPU / RAM / şəbəkə qrafikləri, hazırda çalan mahnı, səs və mikrofon, AI sessiyaları, pomodoro, taymer, webhook dəyərləri, Home Assistant və s. Səhifələri və şablonları birbaşa telefondan dəyiş. Widget-lər istənilən ekran ölçüsünə sığmaq üçün kiçilir. |
| 🔗 **Linklər** | Sevdiyin YouTube mahnılarını, saytları və ya Google axtarışlarını panelə qoy — bir toxunuşla PC-də açılır. |
| 🤖 **AI coding** | Claude Code, Codex və Gemini CLI sessiyalarını canlı gör və telefondan cavab ver: **Allow** / **Always allow** / **Deny**, agent seçimli sual verəndə isə cavabı seç. Başqa istənilən alət və ya skript də kiçik lokal API ilə telefona sual göndərə bilər. |
| 🎛️ **Deck** | Stream Deck tipli düymələr: klaviatura qısayolları, mətn yazmaq, sayt açmaq, proqram/fayl açmaq, media düymələri. Düymələri birbaşa telefondan əlavə edir, dəyişir, rəngləyirsən; yerini dəyişmək üçün basıb saxla və sürüşdür. **Yalnız düymələr** rejimi qalan hər şeyi gizlədir. |
| 🔊 **İdarə** | Sistem səsi və mikrofonu söndürmək, çoxaddımlı makrolar, proseslər siyahısı və "proqramı bağla", Home Assistant düymələri. |
| 🪝 **Avtomatlaşdırma** | Skriptlər, CI və ya ev serveri bir HTTP sorğusu ilə telefona dəyər və bildiriş göndərə bilər. |
| 🖥️ **Ekran** | PC-nin ekranını telefonda gör və toxunaraq idarə et: toxunuş — klik, iki sürətli toxunuş — iki dəfə klik, basıb saxlamaq — sağ klik, sürükləmək, iki barmaqla zoom və scroll, ya da şəklin altındakı touchpad. Həm Wi-Fi-da, həm uzaqdan işləyir. |
| ⏰ **Xatırlatmalar** | "Sabah saat 9-da həkimə zəng etməyi xatırlat" de (azərbaycanca, ingiliscə və ya rusca). Android app həmin vaxt əsl budilnik çalır və istəsən mail göndərir — PC söndürülü olsa belə. PC açıqdırsa, o da zəng çalır. |
| 🌓 **Gecə və gündüz** | Telefonun və PC-nin temasına uyğunlaşır, ya da ayarlardan seç. |
| ⬆️ **Yeniləmələr** | Desktop app özünü yeniləyir (Windows, Linux), telefon səhifəsi də onunla birgə yenilənir. Android app yeni versiyanı özü təklif edir. |
| 🖱️ **Touchpad** | Bir barmaqla hərəkət, toxunuşla klik, iki barmaqla toxunuş — sağ klik, iki barmaqla scroll, iki dəfə toxunub saxlamaqla sürükləmək. Esc/Tab/oxlar/Win/⌘ düymələri olan klaviatura. |
| 📈 **Stats** | Canlı CPU (tarixçə ilə), RAM, GPU, temperatur, disk, şəbəkə sürəti, batareya və uptime. |
| 🔁 **Transfer** | PC clipboard-unu telefona köçür, telefondan mətni PC clipboard-una göndər (və ya birbaşa yazdır), şəkil/faylları PC-yə yüklə, PC-nin paylaşdığı faylları yüklə. |
| 🌍 **Hər yerdən** | İstəsən, kompüteri mobil internetdən və ya başqa şəhərdən relay vasitəsilə idarə et. Mesajlar uçdan-uca şifrələnir, relay onları oxuya bilmir. |
| 🔵 **Bluetooth** | Wi-Fi və internet yoxdursa, Android app PC ilə Bluetooth LE üzərindən danışır: deck, touchpad, panel, göstəricilər, clipboard və kiçik fayllar (ekran görüntüsü üçün Wi-Fi və ya Anywhere lazımdır). Pairing kodu ilə uçdan-uca şifrələnir. İlk qoşulma da Bluetooth ilə olur: hər iki ekranda eyni 6 rəqəmli kod çıxır, PC-də təsdiqləyirsən. |
| 🔒 **Məxfi** | Wi-Fi-da heç nə şəbəkəndən çıxmır. Hesab, izləmə yoxdur. Hər telefon QR koddakı gizli açarla qoşulur. |

## Başlamaq

1. **[Releases](https://github.com/saidmuradkhan/pocketdesk/releases)** bölməsindən kompüterin üçün installer-i yüklə və quraşdır.
2. PocketDesk QR kodlu pəncərə açır (həmçinin tray / menu bar-da işləyir).
3. Telefonun kamerası ilə QR kodu oxut. Hazırdır.
4. **Android**-də app-i quraşdır ([Releases](https://github.com/saidmuradkhan/pocketdesk/releases/latest) bölməsindən `PocketDesk-x.y.z.apk`),
   aç və **Scan QR code** bas. Həmişə tam ekran olur, ekran sönmür, toxunanda titrəyir.
   iPhone-da (və ya app olmadan) brauzerdə **Ana ekrana əlavə et** seç.
5. Evdən kənardasan? Desktop pəncərəsində **Anywhere** tabını aç, yandır və o QR kodu bir dəfə oxut.

> **Windows:** soruşanda firewall-da icazə ver (Private networks).
> **macOS:** **Accessibility** icazəsi ver (System Settings → Privacy & Security), Ekran tabı üçün isə **Screen Recording** icazəsi. App hələ imzalanmayıb: ilk dəfə sağ klik → **Open**.

## İnteqrasiyalar

Hamısı istəyə bağlıdır və desktop pəncərəsinin **Integrations** bölməsində qurulur.

- **AI agentlər:** *Connect* agentin ayarlarına hook-lar əlavə edir (ehtiyat nüsxə saxlanılır). Claude Code — Allow /
  Always allow / Deny və seçimli suallar; Codex CLI — Allow / Deny (Codex-də bir dəfə `/hooks` işlət); Gemini CLI —
  sessiyalar və bildirişlər. ~110 saniyədə cavab olmasa, agent adi qaydada terminalda soruşur. Başqa alətlər üçün
  `POST /api/ai/ask` var (nümunə desktop pəncərəsində və ingiliscə README-də).
- **Webhook-lar:** desktop pəncərəsində göstərilən ünvana JSON göndər, məs.
  `{"id":"build","title":"CI","value":"passing"}` və ya `{"title":"NAS","notify":"Backup bitdi"}`.
- **Home Assistant:** ünvanı və long-lived access token-i yaz. Token yalnız PC-də qalır.
- **Makrolar:** hər sətirdə bir addım — `key mod+l`, `text github.com`, `key enter`, `wait 500`, `media play`.

## İnkişaf

Node.js 20+ lazımdır.

```bash
npm install
npm start          # desktop app-i yığ və işə sal
npm run dev:web    # telefon interfeysini canlı yenilənmə ilə aç
npm run dist       # installer-ləri release/ qovluğuna yığ
npm run relay:dev  # relay-i lokal işə sal (http://127.0.0.1:8787)
```

### Öz relay-ini qur

Relay kiçik bir [Cloudflare Worker](relay/src/index.ts)-dir, şəxsi istifadə üçün pulsuz plan kifayətdir.

```bash
npx wrangler login     # bir dəfə, brauzerdə Cloudflare açılır
npm run relay:deploy   # https://pocketdesk-relay.<subdomain>.workers.dev ünvanını verir
```

Bu ünvanı desktop pəncərəsində **Anywhere → Relay server** xanasına yaz.

## Təhlükəsizlik

- Server yalnız app açıq olanda lokal şəbəkədə işləyir. Hər sorğu pairing açarı tələb edir;
  desktop pəncərəsindəki **New pairing code** bütün telefonları ayırır.
- Trafik lokal şəbəkədə adi HTTP-dir — etibar etdiyin şəbəkədə istifadə et (ev, kafe Wi-Fi-ı yox).
- Qoşulmuş telefon kompüterdə düymə basa və proqram aça bilir — QR kodu parol kimi qoru.
- **Anywhere** rejimi default olaraq söndürülüb. Pairing kodu URL-in fragment hissəsində qalır və serverə getmir.
  Ondan otaq id-si (SHA-256) və AES-256-GCM açarı (HKDF) törədilir, ona görə relay yalnız şifrəli məlumat ötürür.
  Telefon səhifəsini də relay verdiyi üçün onu idarə edənə etibar etməlisən — tam nəzarət üçün öz relay-ini qur.
- **Ekran görüntüsü** WebRTC ilə birbaşa PC-dən telefona gedir (DTLS-SRTP ilə şifrəli; bağlantının qurulması da
  şifrəli kanaldan keçir). Birbaşa yol tapılmasa, JPEG kadrları eyni şifrəli kanalla göndərilir. Eyni anda yalnız bir
  telefon baxa bilər, PC-də bildiriş və **Stop** düyməsi görünür; desktop pəncərəsindən tam söndürmək olar.

## Təşəkkür

Masa paneli, AI icazələri, Control Deck və avtomatlaşdırma ideyaları [PhoneBox](https://github.com/ersinkoc/phonebox)
(MIT) layihəsindən ilhamlanıb. PocketDesk TypeScript-də ayrıca yazılmış həlldir və telefona app quraşdırmaq tələb etmir.

## Lisenziya

[MIT](LICENSE)
