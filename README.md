# task-picker — latentquarry research panel

Araştırma grubunun görev, PR ve makale takibini tek sakin panelde toplayan küçük web uygulaması. Bağımlılık yok, build adımı yok; Node.js ile çalışır ve Docker/Caddy ile yayına alınabilir.

**Canlı:** https://panel.latentquarry.dev

## Ne yapar?

- **Giriş:** GitHub App ile OAuth. Sadece izinli repolara erişimi olan grup üyeleri girebilir; erişim token’ı tarayıcıya verilmez, sunucuda şifreli `HttpOnly` cookie içinde tutulur ve süresi dolmadan sunucu tarafından yenilenir.
- **Görev panosu:** Issue’lar `phase-0` / `phase-1` / `phase-2` / `phase-3` … etiketlerine göre gruplanır; grup içinde issue numarasına göre sıralanır.
  - **Havuz:** tüm görevler (atanmış veya kapanmış olsa da) phase gruplarında kalır; varsayılan olarak her gruptan ilk 4 görev görünür, **“Tüm taskları görüntüle / Daralt”** ile tümü açılır. Üstteki `hazır / bloklu / devam / bitti` istatistikleri filtre butonu olarak çalışır.
  - **Bağımlılıklar:** Issue gövdesindeki `## Dependencies` (veya `blocked by` / `depends on`) satırlarından okunur; sadece Havuz içindeki kartlar arasında çizgi çizilir, çizgiye tıklayınca sağdaki bağımlılık paneli açılır, görev modalında da ağaç listesi görünür.
  - **PR’lar:** açık/taslak PR’lar varsayılan olarak listelenir; `Mergelenenleri göster` ile merge/kapalı PR’lar açılır. Issue-PR bağlantısı `Closes/Fixes #N` veya branch adından kurulur.
  - **Ekip:** her üyenin üzerindeki görevler phase etiketiyle gruplanır.
- **Görev detayı:** Ekranın ortasında büyük modal; açıklama, meta, assignee’ler, etiketler, bağımlılıklar ve **Son hareketler** bulunur. Yorumlar dropdown olarak gelir; tek tek veya **Tümünü aç / Tümünü kapat** ile açılır. Assign checklist’i birden fazla kişiye atamayı destekler; kendini eklerken `Claiming:` yorumu da atılır. Yazma işlemleri için kullanıcının repoda en az **Triage** yetkisi gerekir (Read kullanıcıda assign kutusu uyarı gösterir).
- **Makaleler:** Proje seçicine göre `docs/article_analysis.md` faz/öncelik/gerekçe ve okuma rehberi gösterilir; okunması gereken makaleler Phase 0–3 kartları, gerek yok/atla olanlar Genel görünüm altında listelenir. **Okundu / Okunmadı işaretle** butonları `latentquarry/article-tracking` reposundaki makale issue’suna `/read` veya `/unread` yorumu ekler; mevcut `track-read.yml` workflow’u `data/articles.json`’ı günceller.
- **Tema:** Açık, koyu (VS Code tarzı antrasit) ve koyu lacivert; seçim tarayıcıda saklanır. Yatay scroll yoktur.
- **Güvenlik notu:** Sunucu yalnızca gerekli GitHub API çağrılarını yapar (okuma, yorum, assignee ekleme); repo/issue silme veya `main`’e yazma yetkisi yoktur. Panel hiçbir kişisel veriyi veya secret’ı repoda tutmaz.

## Geliştirme / çalıştırma

Gereken: Node.js 20+ (üretimde Node 24 alpine imajı kullanılır). Runtime npm bağımlılığı yoktur.

```bash
git clone https://github.com/latentquarry/task-picker.git
cd task-picker
npm test
node --check server.js && node --check app.js && node --check core.js
```

Yerelde çalıştırmak için `.env.example` dosyasını `.env` olarak kopyala ve doldur:

- `BASE_URL`, `PORT`, `SITE_ADDRESS` (opsiyonel: `ALT_BASE_URLS`)
- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` (GitHub App — gerçek değerleri commit etme)
- `SESSION_SECRET` (`openssl rand -base64 48`)
- `ALLOWED_REPOS` (virgülle ayrılmış `owner/repo` listesi)
- opsiyonel: `DEFAULT_REPO`, `ALLOWED_LOGINS`, `ARTICLE_REPO`, `ARTICLE_DOCS_REPO`, `ARTICLE_DOCS_PATH`

```bash
npm start
# http://localhost:3000
```

GitHub App ayarları:

- Callback URL: `${BASE_URL}/auth/github/callback` (ek hostname’ler varsa her biri için ayrı callback URI)
- Repository permissions: **Issues: Read and write**, **Metadata: Read**, **Contents: Read**, **Pull requests: Read** (Administration/Contents write yok)
- Repo erişimi: panelde gösterilecek repolar + `article-tracking` (makale takibi için)
- Panelde assign/claim/yorum işlemleri için kullanıcının repoda en az **Triage** yetkisi olmalı (Triage kod push yetkisi vermez)

## Docker / yayın

```bash
docker compose up -d --build
```

Caddy, `SITE_ADDRESS` alan adı için HTTPS sertifikasını otomatik alır; uygulama sadece iç ağda `:3000` dinler. Sunucuda 80/tcp, 443/tcp, 443/udp açık, SSH key-only ve firewall aktif olmalıdır. Üretim `.env` dosyası sadece sunucuda tutulur ve repoya eklenmez.

## Katkı ve operasyon rehberleri

- [CONTRIBUTING.md](CONTRIBUTING.md) — yerel geliştirme, kod düzeni, branch/PR akışı, testler ve commit etmeme kuralları
- [docs/OPERATIONS.md](docs/OPERATIONS.md) — ortam değişkenleri, GitHub App kurulumu, panele yeni repo/proje ekleme (`ALLOWED_REPOS`), alan adları/HTTPS, deploy, erişim devri, secret rotasyonu ve sorun giderme
- [AGENTS.md](AGENTS.md) — insan/AI ajanları için repo kuralları özeti

## Dosyalar

- `server.js` — OAuth, oturum, GitHub API proxy’si, makale/assign uçları
- `core.js` — saf yardımcılar (durum, phase gruplama, PR normalizasyonu, bağımlılık ayrıştırma, markdown, zaman)
- `app.js` — panel arayüzü (görevler, PR’lar, makaleler, modal, bağımlılık, tema)
- `theme.js` — erken tema yükleme
- `index.html`, `styles.css` — tek sayfa arayüz
- `tests/core.test.js`, `tests/server.test.js` — Node birim testleri
- `Dockerfile`, `docker-compose.yml`, `Caddyfile`, `.env.example` — yayın dosyaları
- `CONTRIBUTING.md`, `docs/OPERATIONS.md`, `AGENTS.md`, `.github/workflows/test.yml` — geliştirici/operasyon rehberleri ve CI
