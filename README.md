# task-picker — latentquarry research panel

Araştırma grubunun görev, PR ve makale takibini tek sakin panelde toplayan küçük web uygulaması. Bağımlılık yok, build adımı yok; Node.js ile çalışır ve Docker/Caddy ile yayına alınabilir.

**Canlı:** https://panel.latentquarry.dev

## Ne yapar?

- **Giriş:** GitHub App ile OAuth. Sadece izinli repolara erişimi olan grup üyeleri girebilir; erişim token’ı tarayıcıya verilmez, sunucuda şifreli `HttpOnly` cookie içinde tutulur ve süresi dolmadan sunucu tarafından yenilenir.
- **Görev panosu:** Issue’lar `phase-1` / `phase-2` / `phase-3` etiketlerine göre gruplanır; grup içinde issue numarasına göre sıralanır.
  - **Havuz:** atanmamış güncel görevler; varsayılan olarak her gruptan ilk satır görünür, **“Tüm taskları görüntüle / Daralt”** ile tümü açılır.
  - **PR’lar:** PR’lar açıldıkları andan itibaren (açık / taslak / merge oldu / kapalı) listelenir, branch bilgisi ve son hareketle birlikte takip edilir.
  - **Ekip:** her üyenin üzerindeki görevler phase etiketiyle gruplanır.
- **Görev detayı:** Ekranın ortasında büyük modal; açıklama, meta, assignee’ler, etiketler ve **Son hareketler** bulunur. Yorumlar dropdown olarak gelir; tek tek veya **Tümünü aç / Tümünü kapat** ile açılır.
- **Assign:** Modal altından ekip üyelerinden biri seçilip görev atanabilir. **Birden fazla kişi aynı görevi assign edebilir**; kendini eklerken `Claiming:` yorumu da atılır.
- **Makaleler:** `latentquarry/article-tracking` reposundaki `data/articles.json` ve `travel-route-agent/docs/article_analysis.md` faz tablosundan Phase 0–3 okuma listesi. Kartlarda PDF ve GitHub issue linkleri, P0/P1/P2 önceliği ve okundu durumu bulunur. **Okundu / Okunmadı işaretle** butonları makale issue’suna `/read` veya `/unread` yorumu ekler; mevcut `track-read.yml` workflow’u `data/articles.json`’ı günceller.
- **Tema:** Açık, koyu (VS Code tarzı antrasit) ve koyu lacivert; seçim tarayıcıda saklanır.
- **Güvenlik notu:** Sunucu yalnızca gerekli GitHub API çağrılarını yapar (okuma, yorum, assignee ekleme); repo/issue silme veya `main`’e yazma yetkisi yoktur. Panel hiçbir kişisel veriyi veya secret’ı repoda tutmaz.

## Geliştirme / çalıştırma

Gereken: Node.js 20+ (üretimde Node 24 alpine imajı kullanılır).

```bash
node --test tests/*.test.js
node --check server.js && node --check app.js && node --check core.js
```

Yerelde çalıştırmak için `.env.example` dosyasını `.env` olarak kopyala ve doldur:

- `BASE_URL`, `PORT`, `SITE_ADDRESS`
- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` (GitHub App)
- `SESSION_SECRET` (`openssl rand -base64 48`)
- `ALLOWED_REPOS` (virgülle ayrılmış `owner/repo` listesi)
- opsiyonel: `ALLOWED_LOGINS`, `ARTICLE_REPO`, `ARTICLE_DOCS_REPO`, `ARTICLE_DOCS_PATH`

```bash
npm start
```

GitHub App ayarları:

- Callback URL: `${BASE_URL}/auth/github/callback`
- Repository permissions: **Issues: Read and write**, **Metadata: Read**, **Contents: Read**, **Pull requests: Read** (Administration/Contents write yok)
- Repo erişimi: panelde gösterilecek repolar + `article-tracking` (makale takibi için)

## Docker / yayın

```bash
docker compose up -d --build
```

Caddy, `SITE_ADDRESS` alan adı için HTTPS sertifikasını otomatik alır; uygulama sadece iç ağda `:3000` dinler. Sunucuda 80/443 açık, SSH key-only ve firewall aktif olmalıdır.

## Dosyalar

- `server.js` — OAuth, oturum, GitHub API proxy’si, makale/assign uçları
- `core.js` — saf yardımcılar (durum, phase gruplama, PR normalizasyonu, markdown, zaman)
- `app.js` — panel arayüzü (görevler, PR’lar, makaleler, modal, tema)
- `theme.js` — erken tema yükleme
- `index.html`, `styles.css` — tek sayfa arayüz
- `tests/core.test.js`, `tests/server.test.js` — Node birim testleri
- `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `.env.example` — yayın dosyaları
