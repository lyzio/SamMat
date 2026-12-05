# SamMat

**Sambeställning av mat med Swish.** En liten självhostad webbapp för att samla ihop matbeställningar på jobbet, i föreningen eller på LAN:et.
Folk beställer själva utan konto, du får en färdig orderlista till restaurangen, och alla swishar rätt belopp.

📖 **Så funkar det, med bilder: https://lyzio.github.io/SamMat/**

![Beställningssidan](docs/img/round.png)

## Funktioner

- **Vem som helst startar en runda** och får en länk att dela och en slumpad 6-siffrig PIN att hantera den med. Flera rundor kan pågå samtidigt.
- **Ingen inloggning för att beställa**: namn, e-post, rätt, tillval och bortval. Varje beställning blir en lapp på beställningssidan.
- **Polaroid**: lägg till en bild på din lapp, uppladdad eller som länk. Lappen blir en polaroid med gammal filmkänsla, och den följer med i betalningsmejlet som ett minne, i vykortsformat (hagaki, 100 × 148 mm, 300 dpi) så att den går att skriva ut. Länkade bilder (JPG, GIF eller PNG) hämtas en gång och sparas som uppladdade. Den som inte valde någon bild får en post-it i mejlet i stället.
- **Dricka med antal**: dryck läggs till med +/−. På orderlistan samlas den längst ner, eftersom alla hämtar sin dryck själva.
- **Tillval per rätt**: tillval och bortval kan begränsas till vissa rätter.
- **Storlekar**: en egen kategori per ställe/rätt, en standard och resten som tillägg på priset. Bara icke-standard skrivs i listorna.
- **Aviseringssätt med pris**: admin lägger till sätt att få "Maten är här" (direkt till Signal, ntfy eller en webhook, eller via Apprise för SMS m.m.) med pris per avisering. Mejl är alltid gratis och standard. Avgiften blir en egen rad på beloppet; misslyckas sändningen får personen mejl och avgiften tas bort. Arrangören får en ruta med summan att föra vidare till admin (Swish-QR) och samma sak som mejl, automatiskt en gång efter "Maten är här" samt när hen trycker "Mejla mig det här". Admin kan markera en runda som "utan avgift".
- **Webbnotis och orderkod**: en kanaltyp för webbnotiser (kräver att SamMat sparas som app, guide på `/guide/app`). Mejlet går alltid, notisen är en extra, även vid betalning. Varje order får en sexsiffrig kod som öppnar beställningen (ändra/avboka) på rundans sida medan rundan är öppen, med spärr efter fem fel.
- **Notis om nya lunchrundor**: i den installerade appen kan man slå på en notis utan att beställa eller ha konto. Den följer filtret för ort/företag, högst en notis per telefon och timme. Av från start; admin slår på i `/admin`. Raderas efter `FAVORITE_DAYS` utan att appen öppnats, eller med "Glöm mig".
- **Anonym statistik och Året som gått**: när en rundas datum passerat sparas datum, ställe, rätt/dryck och antal – inga personuppgifter. Statistiken rensas inte, visas i `/admin` och som en sammanfattning på `/aret` 20 december–30 januari. På från start; kan stängas av i `/admin`.
- **Testrunda** (kräver adminlösenordet): märks TEST, inga webhooks eller rundnotiser och räknas inte i statistiken.
- **Flera aviseringssätt, Signal-webhook, arrangören betalar**: aviseringsvalet är kryssrutor (mejl alltid på), arrangören kan stänga av betalda sätt, en Signal-grupp kan vara en webhook med öppen inbjudningslänk på startsidan, och betalsättet "Arrangören betalar" gör att ingen behöver swisha.
- **Ordernummer vid stängning**: numren delas ut när beställningen stängs, sorterade så att lika beställningar hamnar intill varandra. Valfritt maxantal beställningar per runda.
- **Ändra eller avboka själv**: efter beställningen visas en länk som fungerar tills beställningen stänger. Webbläsaren kommer ihåg den.
- **Orderlista utan priser** att läsa upp, kopiera eller skriva ut, t.ex. `#1 (Anna) Vesuvio - Bearnaisesås - Utan lök`, plus en sammanställning per rätt.
- **Stopptid och datum**: rundan kan stänga av sig själv och mejla orderlistan till den som startade den. Den kan också bokas upp till 60 dagar i förväg.
- **Påminnelse med bekräfta/avboka**: dagen innan, samma morgon eller en egen tid.
- **Betala efter eller före**: betalningsmejl efter maten, med pris justerat efter kvittot, eller Swish direkt när man beställt.
- **Swish utan företagsavtal**: QR-kod (även inbäddad i mejlet) och `swish://`-länk med förifyllt belopp och meddelande.
- **Gemensam kostnad**, t.ex. utkörning, delas automatiskt lika på alla. Betalningar räknas i kronor, så ändras något i efterhand mejlas bara mellanskillnaden.
- **Automatisk betalpåminnelse** (valfri) till de som inte swishat, 2–48 timmar efter betalningsmejlet.
- **Samma som förra gången**: kryssar man i "kom ihåg" föreslås samma beställning nästa gång hos samma ställe. Det kräver både e-post och namn, och e-posten sparas bara som en HMAC-nyckel. `/integritet` förklarar vad som sparas och har "Glöm mig".
- **Webhooks** till Teams (Workflows, ingen Entra-admin behövs), Slack, Discord, ntfy, Apprise eller valfri JSON-mottagare: ny runda, runda stängd och maten är här.
- **Mejl** via valfri SMTP-server: *Maten är här*, betalningsmejl, påminnelser och orderlista.
- **Flera orter/kontor**: koppla varje ställe till en ort. Startsidan får en ortväljare, och webhooks kan skickas per ort. Utan inlagda orter syns inget av det.
- **Flera företag i samma hus** (t.ex. ett kontorshotell): en runda kan gälla ett företag eller *Alla i huset*. Startsidan får en företagsväljare, och webhooks kan skickas per företag. Ange företagets e-postdomäner (t.ex. `acme.se`) så kan bara de med en sådan adress beställa i företagets rundor. Utan domäner är det bara ett filter.
- **Installera som app** (PWA) från startsidan: en knapp i Chrome, Edge och Android, och en instruktion för Safari på iPhone, iPad och Mac.
- **Admin** (`/admin`, eget lösenord): ställen, menyer, tillval/bortval och översikt över alla rundor. Klistra in en hel meny på en gång, och lägg in telefon, adress och menylänk per ställe.
- **Svenska och engelska**: SV/EN-knapp på alla sidor. Mejlen kommer på mottagarens språk.
- **Backup**: en säkerhetskopia per dygn i `data/backups/`, sparas i 7 dagar.
- **Ångra**: en borttagen beställning eller avslutad runda kan återställas av arrangören eller admin tills rundan rensas.
- **Skyddade uppgifter**: arrangören ser bara en dold form av e-postadresserna (`an•••@firma.se`), och byts Swish-numret ser de som ska betala en varning.
- **Rensar efter sig**: rundor raderas på riktigt, med namn och e-post, `PURGE_DAYS` dagar efter sitt datum.

## Installera

Kräver Podman eller Docker och en reverse proxy med HTTPS (t.ex. Caddy).
Imagen byggs automatiskt till `ghcr.io/lyzio/sammat` för amd64 (vanliga Intel/AMD-servrar och molnmaskiner). Behöver du ARM, öppna ett ärende på GitHub.

```bash
mkdir -p ~/sammat && cd ~/sammat
curl -LO https://raw.githubusercontent.com/lyzio/SamMat/master/deploy/sammat-compose.yaml
curl -L -o sammat.env https://raw.githubusercontent.com/lyzio/SamMat/master/deploy/sammat.env.example
curl -LO https://raw.githubusercontent.com/lyzio/SamMat/master/deploy/sammat.caddy
chmod 600 sammat.env && nano sammat.env

sudo mkdir -p /opt/container-data/sammat/data
sudo chown -R $(id -u):$(id -g) /opt/container-data/sammat

podman-compose -f sammat-compose.yaml up -d
```

Peka din reverse proxy på `127.0.0.1:8102`. Gå sedan till `/admin`, logga in och lägg in ställen och menyer. Vid en ny installation står lösenordet i loggen (`podman logs sammat`). Har du satt `ADMIN_PIN` loggar du in med den en gång och väljer sedan ett lösenord.

**Glömt adminlösenordet?** Kör `podman exec sammat node reset-password.js` och läs det nya i `podman logs sammat`. Byt det sedan i `/admin`.

**Uppdatera:** `podman-compose -f sammat-compose.yaml pull && podman-compose -f sammat-compose.yaml up -d`

### Inställningar (`sammat.env`)

| Variabel | Betydelse |
|---|---|
| `ADMIN_PIN` | Valfri. Minst 4 tecken. Fungerar bara tills ett adminlösenord är valt. |
| `PUBLIC_URL` | Publik adress, används i länkar i mejl. |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | SMTP (valfritt). Port 465 = TLS, annars STARTTLS. Utan SMTP skickas inga mejl. |
| `MAIL_FROM` | Avsändare, t.ex. `SamMat <sammat@example.com>`. Måste vara verifierad hos mejltjänsten. |
| `PURGE_DAYS` | Rundor raderas så många dagar efter sitt datum (standard 7). |
| `MAX_ACTIVE_ROUNDS` | Max antal rundor samtidigt (standard 30). |
| `CREATE_PIN` | Kräv en PIN för att starta en runda (tomt = vem som helst kan). Den frågas efter först, innan formuläret. 4–8 siffror ger en ruta per siffra. |
| `BACKUP_DAYS` | Daglig backup i `data/backups/`, sparas så många dagar (standard 7, 0 = av). |
| `FLOW_TENANT_ID`, `FLOW_CLIENT_ID`, `FLOW_CLIENT_SECRET` | Entra-app för Teams Workflows när *Vem som helst* inte är tillåtet. Se *Teams via Workflows*. |
| `TRANSLATE_PROVIDER` | `none` (standard), `libretranslate` eller `deepl`. Översätter menyer och rundtexter mellan svenska och engelska. Det som beställare skriver översätts aldrig, och beställningslistan visar originalet. |
| `TRANSLATE_URL`, `TRANSLATE_KEY` | Tjänstens adress (egen LibreTranslate, libretranslate.com eller `https://api-free.deepl.com` / `https://api.deepl.com`) och eventuell API-nyckel. |
| `VERIFY_ORDERS` | `0` stänger av att beställningen måste bekräftas via mejl (standard på, alltid av utan SMTP). En obekräftad beställning syns inte på sidan eller i orderlistan; arrangören kan godkänna den. |
| `PHOTOS` | `0` stänger av bilder på lapparna (standard på). Uppladdade bilder sparas i `data/photos/` och raderas med rundan. |
| `ORDER_LIMIT` | Max antal nya beställningar per IP och 10 minuter (standard 20). |
| `FAVORITE_DAYS` | Hur länge "samma som förra gången" sparas efter senaste beställningen (standard 180). |

En rad per `NYCKEL=värde`, utan citattecken. Värdena läses när containern skapas, så kör `up -d --force-recreate` efter ändringar.

## API och webhooks

Öppna JSON-endpoints (samma som sidorna själva använder):

- `GET /api/rounds`: pågående rundor (titel, ställe, ort, datum, stopptid, antal beställningar) och listan med orter.
- `GET /api/rounds/<kod>`: en runda med meny och "lappar" (namn + rätt).
- `GET /healthz`: `ok`.

Webhooks ställs in under `/admin`. Format: `teams` (Adaptive Card för Teams *Workflows → Post to a channel when a webhook request is received*), `slack` (`{text}`), `discord` (`{content}`), `ntfy` (ämnets adress, t.ex. `https://ntfy.sh/lunch`), `apprise` (Apprise API, t.ex. `http://apprise:8000/notify/<nyckel>`) eller `json`. Inloggning kan skrivas i adressen: `https://user:pass@…` blir Basic, `https://:token@…` blir Bearer. Formatet `json` ser ut så här:

```json
{ "event": "round.created", "text": "🍕 Maja startar en sambeställning: …", "link": "https://…/r/abc123",
  "round": { "slug": "abc123", "title": "…", "place": "…", "location": "Stockholm", "company": "Acme AB", "creator": "…", "date": "2026-11-27", "closeAt": "…", "foodEta": "12:15", "isOpen": true } }
```

Händelser: `round.created`, `round.closed` och `food.arrived`.

### Teams via Workflows

**Vem kan utlösa arbetsflödet?**
- Om ni kan välja *Vem som helst* (Anyone) räcker det. Adressen innehåller en hemlig signatur, så behandla den som ett lösenord.
- Många organisationer har stängt av *Vem som helst*. Då kräver arbetsflödet en Entra-token, annars blir det `HTTP 401`. Be IT om en appregistrering och sätt i `sammat.env`:

  ```
  FLOW_TENANT_ID=<katalog-ID (tenant)>
  FLOW_CLIENT_ID=<program-ID (client) för appen>
  FLOW_CLIENT_SECRET=<klienthemlighet>
  ```

  SamMat hämtar då en token (client credentials, scope `https://service.flow.microsoft.com//.default`) och skickar den med alla webhooks till Power Automate/Workflows. Behörigheter i Graph behövs inte.
  I utlösaren väljer du *Specifika användare i min klientorganisation* och anger **objekt-ID för appens tjänsthuvudnamn** (Enterprise application → Object ID), eller behåller *Alla användare i min klientorganisation*.
  Om det ändå nekas: lägg till appen som medägare till arbetsflödet.

**Till en kanal:** använd mallen *Post to a channel when a webhook request is received* och formatet `teams`.

**Personligt meddelande till alla som beställt** (t.ex. när maten är här):
1. Kryssa i *Skicka med deltagarna* på webhooken i `/admin` (format `teams` eller `json`). Vid *Maten är här* och *Runda stängd* får anropet då en lista `people`:
   ```json
   "people": [{ "nr": 1, "name": "Anna", "email": "anna@firma.se", "order": "Vesuvio", "lang": "sv",
                "message": "🍽️ Maten från Pizzeria Palma är här! Din beställning: #1 Vesuvio" }]
   ```
2. Lägg till *Tillämpa på varje* (Apply to each) på `triggerBody()?['people']` i arbetsflödet.
3. Inuti den: *Publicera meddelande i en chatt eller kanal* (Post message in a chat or channel), med *Publicera som: Flödesrobot* och *Publicera i: Chatta med Flödesrobot*.
   Som *Mottagare*, skriv `items('Tillämpa_på_varje')?['email']`. Som *Meddelande*, skriv `items('Tillämpa_på_varje')?['message']`.
4. Varje persons e-post måste vara deras Teams-adress (UPN). *Testa* skickar en exempelperson med den e-post du anger.

Med detta lämnar e-postadresserna SamMat. Integritetssidan säger det automatiskt när funktionen är på.

**Privat till en person med vanlig text:** välj formatet `json` och skriv `concat(triggerBody()?['text'], ' ', triggerBody()?['link'])` som meddelandetext. Med *Utlösare: Brödtext* får man rå JSON.

### Apprise eller ntfy i en egen container

Kör du Apprise (eller ntfy) som en container som inte är exponerad utåt, kan SamMat ändå nå den. Lägg båda containrarna på ett gemensamt nätverk och använd containerns namn och interna port i webhook-adressen. Ingen port behöver publiceras.

```sh
podman network create notify        # en gång (eller: docker network create notify)
```

Lägg till nätverket i **båda** compose-filerna, alltså både SamMats och Apprises:

```yaml
services:
  sammat:                            # resp. apprise:
    networks: [default, notify]

networks:
  notify:
    external: true
```

Kör sedan `up -d` på båda. Webhook-adressen i `/admin` blir `http://apprise:8000/notify/<nyckel>`, där `apprise` är containerns namn (`container_name`) och `8000` är porten inne i containern, inte en publicerad port. För ntfy blir det t.ex. `http://ntfy:80/lunch`.

- Med rootless Podman måste båda containrarna köras av samma användare för att hamna på samma nätverk.
- `podman network connect notify apprise` fungerar också, men kopplingen försvinner när containern skapas om. Därför är det bättre att skriva in nätverket i compose-filen.
- Testa med knappen "Testa" vid webhooken. Får du `fetch failed` så hittar SamMat inte containern. Kontrollera då namn och nätverk med `podman network inspect notify`.

## Utveckla

```bash
npm install
ADMIN_PIN=0042 DB_PATH=./data/sammat.db node server.js   # http://localhost:3000
```

Bygga imagen lokalt: `podman build -t sammat -f Containerfile .`

Allt ligger i `server.js` (Express + better-sqlite3 + nodemailer) och `public/` (vanlig HTML/JS, inga byggsteg).

## Säkerhet och integritet

- Admin skyddas av ett lösenord (minst 12 tecken, sparat som scrypt-hash). Efter 5 fel per IP spärras det i 15 minuter. Den som kan läsa serverloggen kan läsa ett återställt lösenord.
- PIN-koderna är korta. Efter 10 fel per IP eller 20 per runda spärras inloggningen i 15 minuter. De skyddar enskilda rundor, inget mer.
- Högst 5 nya rundor per IP och timme.
- Avslutade rundor och borttagna beställningar döljs men sparas för att kunna återställas. Vid rensningen (`PURGE_DAYS`) raderas de med `secure_delete` och WAL-checkpoint, så att namn och e-post inte ligger kvar i filen.
- Rundor från 2.23.0 får en 6-siffrig PIN (äldre behåller 4). Den som har PIN-koden ser inte hela e-postadresser; det gör bara inloggad admin.
- "Kom ihåg" är opt-in. E-posten sparas som HMAC med ett slumpat salt per installation, och uppslag kräver både e-post och namn.
- Anonym statistik: datum, ställe, rätt/dryck och antal. Inga personuppgifter och ingen koppling till person eller beställning. Sparas tills vidare, kan stängas av i `/admin`.
- Notis om nya rundor: telefonens notisadress, filtret och språket sparas. Raderas vid avstängning, "Glöm mig", död adress eller efter `FAVORITE_DAYS` utan att appen öppnats. Admin kan stänga av funktionen.
- Inga externa resurser: typsnitten (Bangers, Bitter och Nunito Sans via `@fontsource`) serveras lokalt.

## Valfritt: Authelia framför admin

Det här behövs inte. Kör du redan [Authelia](https://www.authelia.com/integration/proxies/caddy/) kan du lägga den som ett extra lås framför admin. SamMats adminlösenord finns kvar som andra lås. Kräver Caddy 2.5.1 eller senare.

1. **Caddy:** avkommentera blocket i `deploy/sammat.caddy`. Det skickar bara adminadresserna till Authelia:

```
@sammat_admin path /admin /admin/* /admin.html /api/admin/*
forward_auth @sammat_admin authelia:9091 {
	uri /api/authz/forward-auth
}
```

2. **Authelia:** lägg till en regel för SamMats domän. Låt den gälla hela domänen, utan `resources`: Caddy har redan valt ut adresserna, och Authelias `resources` skiljer på stora och små bokstäver, vilket SamMat inte gör.

```yaml
access_control:
  rules:
    - domain: 'sammat.example.com'
      policy: 'two_factor'
```

Reglerna prövas uppifrån och ned och den första som passar gäller, så ingen tidigare regel (t.ex. en `bypass` med jokertecken) får träffa SamMat. Domänen måste också täckas av en post under `session.cookies`.

3. **Kontrollera:** öppna `/admin`, `/ADMIN` och `/admin.html` i ett privat fönster. Alla ska leda till Authelia, medan startsidan öppnas som vanligt.

Tänk på:
- Appens port får inte gå att nå förbi Caddy (behåll `127.0.0.1:8102:3000` eller ett internt nätverk), annars går det att gå runt Authelia.
- Fältet för adminlösenordet när man startar en **testrunda** på startsidan ligger inte bakom Authelia. Det skyddas av lösenordet och spärren efter 5 fel.
- Går Authelia-sessionen ut medan `/admin` är öppen, ladda om sidan.

## Licens

[GNU Affero General Public License v3.0](LICENSE) eller senare. Kör du en ändrad version som en tjänst ska ändringarna också finnas tillgängliga för användarna.

Swish är ett varumärke som tillhör Getswish AB. SamMat har ingen koppling till Swish.
