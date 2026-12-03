# AutoMedia (automedia.vn) — Stack mã nguồn & Tính năng giao diện

> Tài liệu tổng hợp từ mã nguồn tại `data/www/automedia.vn`  
> Phiên bản app: **1.0.0** (web) · Desktop: **1.0.3** · Node **≥ 20** (production dùng Node 22)

---

## 1. Tổng quan sản phẩm

**AutoMedia** (thương hiệu UI: AUTOMEDIA / Veo3 Pro) là nền tảng SaaS tạo video AI:

- Web app React + API Express trên VPS
- Desktop Electron (thin client) load `https://automedia.vn`
- Tạo video qua **Google Veo / Gemini**, tùy chọn **Gmail Ultra** (Playwright + Chrome profile), và foundation **WAN GPU** (self-host / RunPod)
- Hệ thống **AI Credit**, gói **Basic / Pro / Agency / Business**, chế độ **hosted** hoặc **BYOK**
- Thanh toán qua **SePay**; TTS qua **Vbee**; phân tích / SEO / Prompt Studio dùng Gemini / OpenAI

---

## 2. Stack kỹ thuật chi tiết

### 2.1. Runtime & ngôn ngữ

| Lớp | Công nghệ |
|-----|-----------|
| Runtime | Node.js ≥ 20 (ESM `type: module`) |
| Ngôn ngữ chính | JavaScript (`.js` / `.mjs` / `.jsx`) |
| TypeScript (một phần) | Prompt DNA / scene flow (`server/promptEngine/*.ts` → build `tsc -p tsconfig.prompt-dna.json`) |
| Shell / đóng gói | PowerShell (portable Windows), PM2 (`ecosystem.config.cjs`) |

### 2.2. Frontend (Web UI)

| Thành phần | Chi tiết |
|------------|----------|
| Framework | **React 18.3** (`react` / `react-dom`) |
| Entry | `src/main.jsx` → `src/App.jsx` (~4000 dòng, shell + Text→Video chính) |
| Build | **Vite 6** + `@vitejs/plugin-react` |
| Dev server | Port **5173**, proxy `/api` → `127.0.0.1:8787` |
| CSS | Custom `src/index.css` (theme chính) + **Tailwind 3.4** (`prefix: tw-`, tắt preflight) |
| PostCSS | `autoprefixer` |
| State / routing | React state + `sessionStorage` / `localStorage` + hash `#s=&t=` (không dùng React Router) |
| HTTP clients | Các file `*Client.js` gọi `/api/*` (cookies JWT) |

**Dependencies FE liên quan:** không dùng UI kit lớn (không Ant Design / MUI); component tự viết trong `src/components/`.

### 2.3. Backend (API)

| Thành phần | Chi tiết |
|------------|----------|
| Framework | **Express 4.21** (`server/createApp.js`, `server/index.js`) |
| Auth | **JWT** (`jsonwebtoken`) + cookie httpOnly; **bcrypt**; Google OAuth tùy chọn |
| DB người dùng / credit | **better-sqlite3** (file trong `data/`, mặc định `veo3pro.sqlite`) |
| Queue / job | **BullMQ** + **ioredis** (Auto Flow, GPU worker); lưu job file hoặc Redis |
| Upload | **multer** |
| Email | **nodemailer** (OTP / welcome) |
| HTTP client | **undici** |
| Ảnh | **sharp** |
| ZIP | **jszip** |
| Automation Ultra | **Playwright** (Chrome portable + Gmail / Gemini web) |
| LLM SDKs | **openai**; Gemini qua REST (`server/services/geminiRest.js`) |
| Serverless adapter | `serverless-http` + `api/server.js` (Vercel-style) |
| CORS / cookie | `cors`, `cookie-parser` |

**Port production (PM2):** `8788` bind `127.0.0.1` (nginx reverse proxy phía trước).

### 2.4. Desktop (Electron)

| Thành phần | Chi tiết |
|------------|----------|
| Framework | **Electron 36** |
| Updater | **electron-updater** |
| Builder | **electron-builder** (NSIS + Portable Windows x64) |
| App ID | `vn.automedia.desktop` |
| Update feed | `https://automedia.vn/desktop-updates/` |
| Kiến trúc | Thin client — **không** nhúng Node server; load web HTTPS |
| Bảo mật | `contextIsolation`, `nodeIntegration: false`, `sandbox: true`, IPC whitelist |

### 2.5. GPU Worker / Multi-provider video

| Thành phần | Chi tiết |
|------------|----------|
| Package | `server/gpuWorker/` (`automedia-gpu-worker`) |
| Queue | BullMQ + Redis |
| Engines | `mock` / **Wan 2.2 TI2V-5B** (Python trên máy GPU) |
| Cloud | **RunPod Serverless** (opt-in) |
| Router | `server/videoProviders/` — mặc định **Veo**; WAN chỉ bật khi `WAN_SELFHOST_ENABLED` |

### 2.6. AI & dịch vụ bên thứ ba

| Dịch vụ | Mục đích |
|---------|----------|
| Google Gemini / Veo 3.1 | Text, storyboard, ảnh, video (Lite / Fast / Standard), Vision QC |
| Google OAuth | Đăng nhập nhanh |
| OpenAI | Phân tích video (URL/file), một số prompt Text→Video |
| Vbee TTS | Text → giọng nói (App ID + Token) |
| SePay | Webhook thanh toán → cộng credit / kích hoạt gói |
| Playwright + Chrome | **Gmail Ultra** — tạo video qua web Gemini mà không trừ credit hệ thống khi thành công |
| Wan / RunPod | Video GPU self-host (opt-in) |

### 2.7. DevOps & đóng gói

| Mục | Chi tiết |
|-----|----------|
| Process manager | PM2 (`ecosystem.config.cjs`, app name `veo3pro`) |
| Scripts npm | `dev` (Vite + API concurrently), `start`, `worker`, `gpu-worker`, `build` |
| Portable Windows | `scripts/package-windows-portable.ps1`, `Veo3Pro.bat` |
| Deploy frontend | Vite `dist/` phục vụ static bởi Express production |
| Config mẫu | `.env.example` (JWT, Gemini, Vbee, Redis, Flow, Ultra, WAN, RunPod…) |

### 2.8. Cấu trúc thư mục chính

```
automedia.vn/
├── src/                    # React UI
│   ├── App.jsx             # Shell, sidebar, Text→Video, settings wiring
│   ├── components/         # Panel theo module
│   ├── *Client.js          # API clients
│   └── index.css           # Theme / layout
├── server/
│   ├── createApp.js        # Express app + mount routes
│   ├── routes/             # REST routers
│   ├── services/           # Business logic (auth, veo, credit, ultra…)
│   ├── promptEngine/       # Prompt DNA / compiler / scenes
│   ├── flow/               # Auto Flow pipeline stages
│   ├── queue/              # BullMQ
│   ├── videoProviders/     # Veo / Wan router
│   └── gpuWorker/          # GPU HTTP + Wan / RunPod
├── desktop/                # Electron thin client
├── api/                    # Serverless entry
├── data/                   # SQLite, flow jobs, uploads (runtime)
├── dist/                   # Vite build output
├── downloads/              # Artifact tải về
└── desktop-updates/        # Feed cập nhật Desktop
```

### 2.9. API surface (tóm tắt)

| Prefix | Chức năng |
|--------|-----------|
| `/api/auth` | Đăng ký, login, logout, OTP, Google OAuth, profile, đổi mật khẩu |
| `/api/veo` | Start / status / download video Veo |
| `/api/video` | Tạo video (create routes) |
| `/api/video-providers` | Multi-provider list/health |
| `/api/prompt` | Prompt Studio / character registry / scene engine |
| `/api/prompt-studio-draft` | Lưu draft Prompt Studio |
| `/api/flow` | Auto Flow (generate, job, assets, merge download) |
| `/api/video-analysis` | Phân tích video |
| `/api/youtube-seo` | SEO YouTube |
| `/api/vbee` | TTS Vbee |
| `/api/text-video` | Finalize Text→Video (cast / scenes) |
| `/api/product` | Resolve link sản phẩm (Shopee/TikTok…) |
| `/api/tools` | Công cụ (Chrome profiles, Ultra, prefs…) |
| `/api/user-keys` | API keys theo user (BYOK) |
| `/api/credit` | Ví credit / entitlement |
| `/api/admin/credit` | Admin credit |
| `/api/org` | Org seats (Agency/Business) |
| `/api/pricing` | Catalog gói |
| `/api/payments` | Thanh toán + webhook SePay |
| `/api/health` | Health check |
| `/downloads` | Tải file đóng gói |

---

## 3. Kiến trúc giao diện (layout)

### 3.1. Shell chung

- **Sidebar trái:** brand `AUTOMEDIA` + nhóm menu + menu tài khoản (avatar, badge gói Free/Pro…)
- **Main:** header (tiêu đề section + hint) + nội dung panel
- **Desktop:** thêm `DesktopAppHeader`, `DesktopUpdateBanner` / badge cập nhật, nút tải Desktop
- **Auth gate:** nếu chưa đăng nhập → `AuthGate` / `AuthGateForm` (full screen)

### 3.2. Nhóm menu sidebar

#### TEXT & Ý TƯỞNG
| Menu | Section id | Component chính |
|------|------------|-----------------|
| Prompt Studio | `prompt-studio` | `PromptStudioPanel` |
| Phân tích video | `video-analysis` | `VideoAnalysisModule` |
| SEO YouTube | `youtube-seo` | `YoutubeSeoPanel` |

#### SINH VIDEO
| Menu | Section id | Component / vùng UI |
|------|------------|---------------------|
| Text → Video | `text-video` | Form trong `App.jsx` + `TextVideoStudio` / `TextVideoResultsPanel` |
| Ảnh → Video | `image-video` (+ `auto-flow`, `ingredients`) | Form classic trong `App.jsx` + `AutoFlowPanel` |
| Video Marketing | `video-marketing` | `VideoMarketingPanel` |
| Nhân vật → Ingredients | `characters-map` | `CharactersMapPanel` |

#### ẢNH / ÂM THANH / HẬU KỲ
| Menu | Section id | Component |
|------|------------|-----------|
| Text → Âm thanh | `text-to-audio` | `TextToAudioPanel` |
| Thư viện giọng | `voice-library` | `VoiceLibraryPanel` + `VoiceCloneTab` |

#### CÀI ĐẶT
| Menu | Section id | Component |
|------|------------|-----------|
| Bảng giá | `service-plans` / `pricing` | `PricingPage` / credit wallet / checkout |
| Cài đặt | `settings` | Overview / API / Profile Ultra / Logs |

#### Menu tài khoản (popup)
- Tài khoản → `account` (`AccountPanel`)
- Lịch sử → nhảy Text→Video tab Videos
- Bảng giá / Nâng cấp Pro / Quản lý gói
- Đăng xuất

---

## 4. Tính năng giao diện chi tiết theo module

### 4.1. Đăng nhập / Đăng ký (`AuthGate`)

- Đăng ký email + mật khẩu
- Đăng nhập mật khẩu
- **OTP email** (request / verify) — phụ thuộc SMTP
- **Google OAuth** (nếu cấu hình `GOOGLE_CLIENT_ID`)
- Đổi / đặt lại mật khẩu qua OTP
- Cookie session JWT (httpOnly)

### 4.2. Prompt Studio

**Mục đích:** lên ý chủ đề, preset, prompt từng cảnh (nhân vật, thoại, bối cảnh, negative) rồi đưa sang tạo video.

**UI chính:**
- Kế hoạch / lĩnh vực (dropdown industry), số lượng chủ đề (kế hoạch 365)
- Upload tài liệu tham chiếu
- Chủ đề video, **Preset** (TikTok giáo dục, Điện ảnh, Viral, Bán sách, Review phim…)
- Phong cách, số khối prompt (1–20), tỷ lệ khung hình, độ dài clip 3–8s
- Nhân vật / đối tượng, phong cách nhân vật, giọng, ngôn ngữ
- Slider mức độ hài hước, bối cảnh ưu tiên, nội dung cấm (negative)
- Kết quả dạng **scene cards** (title + prompt), copy / export / gửi sang Text→Video
- Lưu draft (`prompt-studio-draft`)

**Backend liên quan:** Prompt Engine (Prompt DNA, character registry, scene uniqueness, dialogue budget…).

### 4.3. Phân tích video

**Nguồn đầu vào:**
- URL TikTok / Facebook / Reels
- Upload MP4/MOV
- (Hỗ trợ tải không logo / URL tùy API)

**Kết quả UI:**
- Hook, CTA
- Cấu trúc nội dung, phong cách hình ảnh
- Dàn ý / kịch bản
- Prompt AI tái sử dụng (copy)

### 4.4. SEO YouTube

**Đầu vào:** chủ đề / mô tả video, ngôn ngữ (VI, EN, ES, FR, DE, JA, KO, ZH, PT, ID, TH…)

**Đầu ra:**
- Nhiều biến thể **title**
- Description (~250 từ)
- Tags / keywords (~25)
- Pinned comment
- Gợi ý / sinh **thumbnail** theo style: Ảnh thật, 3D, Điện ảnh, Hoạt hình, Tối giản
- Xuất ZIP / TXT / copy all / reset

### 4.5. Text → Video (tính năng cốt lõi)

**Form tạo:**
- Prompt / kịch bản text
- Model: **Veo 3.1** (chất lượng cao) / **Fast** / **Lite** / tùy chọn **WAN GPU**
- Độ phân giải: 720p / 1080p / 4K (Lite không 4K)
- Tỷ lệ: **16:9** hoặc **9:16**
- Ngôn ngữ thoại: VI / EN / VI+EN
- Quality tier: Tiêu chuẩn / Cao / Ultra
- WAN quality: FAST / BALANCED / QUALITY (steps)
- **~40 phong cách video** (hoạt hình 2D/3D, Pixar, anime, CCTV, Netflix, Hollywood, POV, drone, timelapse…)
- Tone giọng kể chuyện (nữ trẻ, nam trầm, bán hàng CTA, podcast…)
- Số phân cảnh (multi-scene)
- Ưu tiên **Gmail Ultra** (Chrome profile) hoặc API/credit hệ thống

**Panel kết quả (`TextVideoResultsPanel`) — 5 tab:**
1. **Nhân vật & Bối cảnh** — cast / background do Gemini sinh
2. **Phân cảnh** — scene list (`@CHAR` / `#BACKGROUND`)
3. **Prompts** — prompt chi tiết từng cảnh, xem/sửa
4. **Videos** — preview, tải, lưới/danh sách, auto-save (Desktop)
5. **Logs** — nhật ký API / lỗi

**Tích hợp Desktop:** auto download, credit badge trên header.

### 4.6. Ảnh → Video / Ingredients / Auto Flow

**Ảnh → Video**
- 1 ảnh → video (khung đầu)
- Tab Image / Start–End: tùy chọn ảnh cuối để nội suy
- Clip ~8s tùy model

**Ingredients (Nhân vật → Video)**
- Tối đa **3 ảnh tham chiếu** (nhân vật / sản phẩm) + prompt
- Giữ khuôn mặt xuyên suốt clip (Veo Ingredients)

**Tạo Ảnh AI / Auto Flow (`AutoFlowPanel`)**
- Pipeline bước: Plan & storyboard → Images (QC) → Video + merge
- Gemini storyboard + sinh ảnh + Veo Ingredients
- Theo dõi job, tải asset / video final

### 4.7. Video Marketing

- Dán link sản phẩm (**Shopee / TikTok**…) → resolve ảnh + mô tả
- Upload / chọn ảnh chính, dán link ảnh khung đầu
- Model Veo, tỷ lệ 9:16/16:9, độ phân giải, ngôn ngữ
- Tone: Bán hàng CTA / Cao cấp / Review / Hook mạnh
- Chế độ chạy: chỉ lấy TT / Prompt+Video / Prompt+Ảnh AI+Video / Full
- Grid task: chạy, xem video, CTA 9:16

### 4.8. Nhân vật → Ingredients

- Đặt tên nhân vật, giới, ảnh mặt
- Sinh block mô tả đồng bộ
- Gán vào 3 slot Ingredients rồi chuyển sang tạo video

### 4.9. Text → Âm thanh

- Đọc văn bản bằng **Web Speech API** (trình duyệt) — miễn phí
- Chọn giọng từ thư viện (Vbee / community)
- Nút chuyển sang tạo video từ cùng văn bản
- Xuất file âm thanh chất lượng cao: **roadmap** (ghi chú UI)

### 4.10. Thư viện giọng & Nhân bản giọng

**Thư viện (`VoiceLibraryPanel`):**
- Tab giọng **Vbee** và **cộng đồng**
- Tìm kiếm, lọc, sắp xếp A↔Z
- Preview / chọn giọng dùng cho TTS hoặc video
- Thống kê community (users, ký tự…)

**Nhân bản giọng (`VoiceCloneTab`):**
- Upload file mẫu hoặc ghi âm trong trình duyệt
- Flow Fast vs Pro (so sánh)
- Xử lý cục bộ phía client (không đẩy mẫu lên server theo mô tả UI)

### 4.11. Cắt & ghép video

- Section `video-split-merge` tồn tại trong code
- UI: cần FFmpeg server — đánh dấu **roadmap**

### 4.12. Bảng giá / Credit / Thanh toán

**Hai chế độ mua:**
1. **API riêng (BYOK)** — không trừ AI Credit hệ thống  
2. **API AutoMedia (hosted)** — có credit hàng tháng + mua thêm pack

**Gói (hosted — tham chiếu catalog DB):**

| Gói | Giá (VND) | Credit/tháng | Users | Concurrent |
|-----|-----------|--------------|-------|------------|
| Basic | 399.000 | 800 | 1 | 1 |
| Pro | 799.000 | 1.800 | 3 | 2 |
| Agency | 1.690.000 | 4.000 | 10 | 5 |
| Business | 3.490.000 | 8.500 | 30 | 10 |

(BYOK có bảng giá riêng, `monthly_credit = 0`.)

**Chu kỳ:** Tháng / 6 tháng (−10%) / Năm (−20%)

**Pack credit:** 1.000 / 3.000 / 5.000 / 10.000 credit

**UI:**
- `PricingPage` — so sánh gói, badge “Phổ biến nhất” (Pro)
- `CreditWalletPanel` — số dư, lịch sử
- `PaymentCheckoutModal` — QR/chuyển khoản SePay, trạng thái pending/paid/expired/failed
- `OrgSeatsPanel` — quản lý ghế thành viên (Agency/Business)
- `AdminCreditPanel` — admin điều chỉnh credit / giá

**Định giá tiêu thụ (ví dụ):** Veo Lite/Fast/Standard theo độ phân giải; text generation; TTS; image; video analysis — bảng `ai_credit_prices`.

### 4.13. Tài khoản (`AccountPanel`)

- Email, hồ sơ
- Badge gói: Basic / Pro / Agency / Business (+ `_byok`)
- Đổi mật khẩu
- Liên kết quản lý billing (`/account-billing`)

### 4.14. Cài đặt (`settings`)

**Tab (lưu `sessionStorage`):**
- **Tổng quan** — nguồn video hiện tại, số profile Ultra sẵn sàng, fallback credit
- **Kết nối API / Profile** — Chrome portable profiles, Ultra enable/status, proxy
- **API keys** — Gemini / OpenAI / Grok theo profile hoặc theo tài khoản; bật/tắt từng key
- **Logs** — nhật ký cấu hình / vận hành

**Ưu tiên nguồn tạo video:**
1. Gmail Ultra (Chrome profile đã login) — không trừ credit khi thành công  
2. API key theo Chrome profile  
3. API key tài khoản app  
4. API key `.env` server  

**Chế độ fallback credit:** Hỏi trước / Tự động / Không bao giờ dùng credit hệ thống.

**Profile Gmail Ultra (`ProfileGmailUltraPanel`):**
- Trạng thái: Sẵn sàng / Cần đăng nhập / Proxy lỗi / Hết quota / Tạm tắt / Chưa kiểm tra
- Thêm / mở / xóa Chrome portable profile
- Gắn proxy, kiểm tra Ultra

### 4.15. Hệ sinh thái (section `ecosystem`)

- Mô tả luồng Google: Gemini (prompt) → Imagen / Nano Banana (ảnh) → Veo (video)
- Ghi chú hạn mức phụ thuộc gói Google AI / Workspace

### 4.16. Tính năng Desktop-only trên UI

- `DesktopAppHeader` — credit, settings, BYOK indicator
- `DesktopUpdateBanner` / `DesktopUpdateBadge` — cập nhật phiên bản
- `DesktopDownloadButton` — tải installer / portable
- `autoSaveVideo` / `desktopDownload` — lưu video về máy qua `window.electronAPI`
- Theme class `app-shell--desktop`

---

## 5. Luồng nghiệp vụ chính (UI → Backend)

```mermaid
flowchart LR
  A[Prompt Studio / Text] --> B[Text → Video form]
  B --> C{Nguồn video?}
  C -->|Ultra| D[Playwright + Chrome profile]
  C -->|API / Credit| E[/api/veo hoặc /api/video]
  C -->|WAN opt-in| F[GPU Worker / RunPod]
  D --> G[MP4 kết quả]
  E --> G
  F --> G
  G --> H[Tab Videos + Auto-save Desktop]
```

**Auto Flow:**

```text
POST /api/flow/generate
  → storyboard (Gemini)
  → images + Vision QC
  → video clips (Veo)
  → merge
  → download final
```

---

## 6. Gói phụ thuộc npm (web — tóm tắt)

**Runtime:** `express`, `react`, `react-dom`, `better-sqlite3`, `bcrypt`, `jsonwebtoken`, `bullmq`, `ioredis`, `cookie-parser`, `cors`, `multer`, `nodemailer`, `openai`, `playwright`, `sharp`, `jszip`, `undici`, `serverless-http`

**Dev:** `vite`, `@vitejs/plugin-react`, `tailwindcss`, `postcss`, `autoprefixer`, `typescript`, `concurrently`, `cross-env`, `kill-port`

**Desktop:** `electron`, `electron-builder`, `electron-updater`

---

## 7. Ghi chú vận hành nhanh

| Mục | Giá trị |
|-----|---------|
| Dev UI | `npm run dev` → Vite `:5173` + API `:8787` |
| Production | `npm run build` rồi PM2 `veo3pro` (API `:8788`) |
| Worker queue | `npm run worker` (khi `FLOW_USE_QUEUE=true`) |
| GPU worker | `npm run gpu-worker` |
| Domain | https://automedia.vn |
| Desktop updates | https://automedia.vn/desktop-updates/ |

---

## 8. Roadmap đã ghi trong UI

- Xuất file âm thanh chất lượng cao từ Text → Âm thanh
- Cắt & ghép video server-side (FFmpeg)

---

*File được tạo tự động từ khảo sát mã nguồn. Khi thêm module UI/API mới, nên cập nhật mục 2.9 và mục 4 tương ứng.*
