# task-picker

Tüm projeler için minimal, sakin bir GitHub görev panosu. Tek sayfa, sıfır bağımlılık, build adımı yok; tarayıcıda çalışır (Linux, macOS, Windows).

**Canlı:** https://latentquarry.github.io/task-picker/

## Ne yapar?

- Tek panelde ekip üyelerini GitHub avatarları ve isimleriyle gösterir; her üyenin altında üzerindeki görevler ve durumları (`hazır`, `devam ediyor`, `bloklu`) listelenir.
- Üyeler GitHub collaborators / assignee / yorum yazarlarından otomatik çıkarılır; botlar gizlenir.
- **Havuz** sütunu atanmamış görevleri gösterir: hazır olanlar üstte, bloklu olanlar altta soluk durumla.
- Her görev kartında son yorumdan tek satır "ne yaptı" özeti görünür; karta tıklayınca açıklama, etiketler, son yorumlar ve GitHub linki açılır.
- **Claim et**: token varsa kullanıcı kendini assignee yapar ve `Claiming: ...` yorumunu ekler. Token yoksa claim yorumunu panoya kopyalar.
- Çoklu proje: üstteki seçiciden projeler arasında geçiş; Ayarlar'dan `owner/repo` ekle/kaldır.
- **Yenile** GitHub issue'larını, yorumları, ekip listesini ve son commit'i yeniden çeker; üst satırda `branch · sha · commit mesajı` görünür.

## Açma yolları

1. **Tarayıcı:** yukarıdaki GitHub Pages adresini aç. İlk açılışta `owner/repo` yaz (private repo için token ekle).
2. **Yerel:** `index.html` dosyasına çift tıkla; hiçbir kurulum gerekmez. İstersen basit bir statik sunucu:
   - macOS / Linux: `python3 -m http.server 8080`
   - Windows: `py -m http.server 8080`
3. **Kendi kopyan:** repoyu fork'la veya klonla, `config.example.json` dosyasını `config.json` olarak kopyalayıp varsayılan projeleri yaz.

URL parametresi: `?repo=owner/repo` aktif projeyi açar.

## Token

- Public repolar okuma için token istemez (saatte 60 API isteği).
- Private repolar (veya claim/yorum yazmak) için Ayarlar'dan GitHub token gerekir (saatte 5000 istek).
- Fine-grained token: Repository access → ilgili proje; Permissions → **Issues: Read and write**, **Metadata: Read**. Ekip arkadaş listesini görmek için kullanıcının repo erişimi olmalı.
- Token sadece tarayıcının `localStorage` alanında saklanır ve yalnızca `https://api.github.com` adresine gider. Sunucu yoktur; token repoya asla yazılmaz.

## Durum kuralları (etiketlerden)

- `blocked` veya `status:blocked` etiketi → **bloklu**
- Aksi halde assignee varsa → **devam ediyor**
- Aksi halde açık issue → **hazır**

Etiket adları özelleştirilebilir değil; her repo'da aynı basit kural çalışır: `status:ready`, `blocked` (opsiyonel), track/size/cu etiketleri sadece detayda görünür.

## Test

```bash
node --test tests/*.test.js
```

## Dosyalar

- `index.html`, `styles.css` — tek panel arayüz
- `core.js` — durum, gruplama, markdown, zaman yardımcıları (saf fonksiyonlar; test edilir)
- `app.js` — GitHub REST API, render, drawer, settings, claim
- `tests/core.test.js` — Node ile birim testleri
