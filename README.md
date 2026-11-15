# Sohbet

Birebir ve grup mesajlaşma uygulaması, uçtan uca şifreli: Next.js 16, Socket.IO, PostgreSQL, Drizzle ORM, TanStack Query ve Zustand.

## Docker ile çalıştırma

```bash
cp .env.example .env   # BETTER_AUTH_SECRET değerini doldurun: openssl rand -base64 32
docker compose up --build
```

Uygulama http://localhost:3000 adresinde açılır. Migration'lar sunucu başlarken otomatik uygulanır.

| Değişken | Varsayılan | Açıklama |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | `chat` | Veritabanı şifresi. Üretimde mutlaka değiştirin. |
| `BETTER_AUTH_SECRET` | (zorunlu) | Oturum çerezlerini imzalar. Değişirse tüm oturumlar kapanır. |
| `BETTER_AUTH_URL` | `http://localhost:3000` | Uygulamanın tarayıcıdan erişilen adresi. İstekler bu kaynağa göre doğrulanır. |
| `COOKIE_SECURE` | `false` | HTTPS arkasında `true` yapın. |
| `UPLOAD_DIR` | `data/uploads` | Şifreli ek dosyaların klasörü. Docker'da `uploads` biriminde durur; yedeklerinize dahil edin. |
| `APP_PORT` | `3000` | Uygulamanın dış portu. |
| `DB_PORT` | `5432` | Veritabanının `127.0.0.1` üzerindeki portu. |

## Yerel geliştirme

```bash
cp .env.example .env
docker compose up -d db
npm install
npm run dev
```

| Komut | İşlev |
| --- | --- |
| `npm run dev` | Geliştirme sunucusu (Next + Socket.IO) |
| `npm run build` / `npm start` | Üretim derlemesi ve çalıştırma |
| `npm run typecheck` | Tip kontrolü |
| `npm test` | Şifreleme testleri |
| `npm run db:generate` | `src/db/schema.ts` değişince yeni migration üretir |
| `npm run db:studio` | Drizzle Studio |

## Mimari

- **`server.ts`**: Next ve Socket.IO'yu aynı HTTP sunucusunda çalıştırır. Bu özel sunucu nedeniyle Next'in `standalone` çıktısı kullanılamaz.
- **`src/server/socket.ts`**: Gerçek zamanlı olaylar. Mesaj gönderme socket üzerinden yapılır; geçmiş ve listeler REST ile alınır.
- **`src/server/chat-service.ts`**: Veritabanı işlemleri.
- **TanStack Query**: Sunucu verisi (sohbetler, mesaj sayfaları). Socket olayları önbelleği doğrudan günceller (`src/lib/chat-cache.ts`).
- **Zustand** (`src/stores/chat-store.ts`): Yalnızca istemcide yaşayan durum: bağlantı, çevrimiçi kullanıcılar, yazıyor bilgisi, taslaklar, onay bekleyen mesajlar.
- **Arama**: Sohbet listesi önbellekte süzülür. Sohbet içi arama, mesajlar şifreli olduğu için tarayıcıda çalışır; son 2000 mesajı indirip çözerek tarar. İkisi de Türkçe karakter ve büyük/küçük harf duyarsızdır (`src/lib/search.ts`).
- **Profil**: Kullanıcı adının benzersizliği yazarken denetlenir, ama kesin kontrol veritabanı kısıtındadır. Ad değişikliği `user:updated` olayıyla sohbet paylaşılan kişilere yansır; şifre değişince diğer oturumlar kapanır.
- **Kimlik doğrulama** (`src/lib/better-auth.ts`): Better Auth, `/api/auth/*` altında kullanıcı adı ve şifreyle çalışır. Oturumlar veritabanında tutulur ve 30 gün geçerlidir; kullanıldıkça uzar. Socket bağlantısı da aynı çerezle doğrulanır, oturum silinince kapatılır. Uygulamada e-posta yoktur; Better Auth zorunlu tuttuğu için `users.email` kullanıcı adından üretilir.

## Uçtan uca şifreleme

Yeni mesajların içeriğini yalnızca sohbetin üyeleri okuyabilir; sunucu ve veritabanı yalnızca şifreli zarfı görür. Kullanıcı için ayrı bir adım yoktur: anahtarlar kayıt sırasında oluşur, yeni cihazda giriş yapınca geri gelir. Kod `src/lib/e2e/` altındadır ve yalnızca tarayıcının WebCrypto API'sini kullanır.

- **Kimlik**: Her kullanıcının bir ECDH P-256 (şifreleme) ve bir ECDSA P-256 (imza) anahtar çifti vardır. Özel anahtarlar IndexedDB'de çıkarılamaz `CryptoKey` olarak durur.
- **Mesaj**: Rastgele içerik anahtarıyla AES-256-GCM. İçerik anahtarı tek kullanımlık ECDH + HKDF ile her üyeye (gönderen dahil) ayrı sarılır, zarf imzalanır. Sohbet, gönderen ve `clientId` şifrelemeye bağlıdır.
- **Çoklu cihaz**: Özel anahtarlar, hesap şifresinden PBKDF2 (600.000 tur) ile türetilen anahtarla şifrelenip sunucuda yedeklenir. Girişte tarayıcı yedeği açar. Şifre değişince yedek aynı işlemde yeniden şifrelenir. Çıkışta anahtar cihazdan silinir.
- **Ek dosyalar**: Tarayıcıda dosyaya özel rastgele anahtarla AES-256-GCM ile şifrelenip yüklenir; sunucu diskte yalnızca rastgele kimlikli şifreli bayt tutar (`UPLOAD_DIR`). Anahtar, dosya adı ve tür imzalı mesajın içindedir, bu yüzden sunucu dosyayı değiştiremez. Görsel dışındaki dosyalar tarayıcıda açılmaz, yalnızca indirilir; SVG de bu yüzden dosya sayılır. Bir dosya en fazla 50 MB, bir mesaj en fazla 10 dosya olabilir. Yüklenip 24 saat içinde gönderilmeyen dosyalar temizlenir.
- **İletme**: Mesaj tarayıcıda çözülüp hedef sohbetin üyeleri için yeniden şifrelenir, ekler de yeniden yüklenir. "İletildi" etiketi imzalı içeriktedir; özgün gönderen hedef sohbette görünmez.
- **Silme**: "Benden sil" mesajı yalnızca o kullanıcının görünümünden kaldırır. "Herkesten sil" gönderene 48 saat içinde açıktır; zarf ve ek dosyalar sunucudan kalıcı olarak silinir, satır yalnızca "Bu mesaj silindi" göstergesi için kalır. "Sohbeti temizle" o ana kadarki mesajları, "Sohbeti sil" ise sohbeti de listeden yalnızca o kullanıcı için kaldırır; diğer üyeler etkilenmez, okundu bilgisi gönderilmez. Silinen sohbet yeni mesaj gelince yalnızca yeni mesajlarla listeye döner.
- **Anahtar değişimi**: Bir kişinin anahtarı değişirse mesajlaşma durmaz, sohbette "güvenlik kodu değişti" bildirimi çıkar. Sohbet başlığındaki kilit simgesi, iki tarafta aynı görünmesi gereken güvenlik kodunu gösterir.
- **Düz metne geri dönüş yoktur**: Bir üyenin anahtarı yoksa (uygulama güncellendikten sonra hiç giriş yapmadıysa) o sohbete mesaj gönderilemez. Şifreleme gelmeden önce yazılmış mesajlar veritabanında düz metin kalır.

### Neye karşı korumaz

- **Şifre sunucudan geçer**: Hesap şifresi girişte sunucuya gider ve yedeği de o açar. Veritabanı sızıntısında saldırganın şifreyi kırması gerekir; zayıf şifreler kırılabilir. Giriş isteklerini kaydeden veya kodu değiştiren bir sunucu işletmecisi mesajlara ulaşabilir.
- **Uygulama kodu sunucudan gelir**: Kötü niyetli bir sunucu, tarayıcıya anahtarları sızdıran kod gönderebilir. Bu tasarım en çok veritabanı sızıntısına karşı korur.
- **İleri gizlilik yoktur**: Anahtarlar uzun ömürlüdür. Özel anahtar ele geçirilirse eski mesajlar da okunur. Bunun için Signal veya MLS gibi anahtar döndüren bir protokol gerekir.
- **Üst veri görünürdür**: Sunucu kimin kiminle ne zaman konuştuğunu, mesaj ve ek dosya boyutunu, ek sayısını, okundu ve yazıyor bilgisini, kullanıcı ve grup adlarını görür. Dosya adı ve türü görmez.
- **Herkesten silme kopyaları geri almaz**: İçerik sunucudan kalkar ve açık istemcilere silindiği bildirilir, ama karşı tarafın önceden kaydettiği, ekran görüntüsü aldığı veya değiştirilmiş bir istemciyle sakladığı kopyalar silinemez.
- **Görsel üst verisi korunur**: Görseller yeniden kodlanmaz; dosyadaki konum gibi EXIF bilgileri alıcılara ulaşır.
- **Yalnızca güvenli bağlamda çalışır**: Tarayıcı WebCrypto'yu yalnızca HTTPS veya localhost üzerinde açar. Yerel ağdan `http://192.168...` ile açılan uygulama kullanılamaz.

## Bilinen sınırlar

Çevrimiçi durumu ve hız sınırları süreç belleğinde tutulur, ek dosyalar yerel diskte durur; bu yüzden uygulama tek örnek çalışacak şekilde tasarlandı. Birden çok örnek için Socket.IO Redis adapter'ı, ortak bir hız sınırı deposu ve paylaşılan dosya deposu gerekir. Dosyalar tarayıcıda bellekte şifrelendiği için boyut sınırı 50 MB tutuldu. Kullanıcı başına toplam depolama kotası yoktur.
