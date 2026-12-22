# DevPilot

DevPilot is organized as a two-part application:

- `frontend/` contains the React + Vite client.
- `backend/` contains the Node.js + Express API.
- `api/` contains the Vercel serverless API entry point.

## Development

Install and run the frontend from `frontend/`:

```bash
cd frontend
npm install
npm run dev
```

Run the backend in a second terminal:

```bash
cd backend
npm install
npm run dev
```

The frontend proxies `/api` requests to `http://localhost:5000` during development.

### Backend environment

Copy the repository-root `.env.example` or `backend/.env.example` to the environment file used by the backend and replace only the documented placeholders with deployment values. The backend currently sends transactional email through the Brevo HTTP API, so configure:

- `MONGO_DB_NAME` — the explicit application database name; use `devpilot` locally and in hosted environments. This is passed to Mongoose as `dbName` and takes precedence over any database name embedded in `MONGO_URI`.
- `BREVO_API_KEY` — the server-side Brevo API key.
- `EMAIL_FROM` — the verified sender address, optionally in `Name <address>` form.
- `EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS` — optional resend cooldown; it defaults to 60 seconds.

Brevo is used for account-verification and password-reset emails. SMTP variables such as `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_SECURE`, `EMAIL_USER`, and `EMAIL_PASSWORD` are not used by the current implementation. If `BREVO_API_KEY` or `EMAIL_FROM` is missing or invalid, email delivery fails before or during the Brevo request: signup keeps the created account unverified and reports that the email could not be sent, verification resend reports failure and restores the previous code state, and password-reset requests keep their generic public response while clearing the failed reset state.

### Hosted generation

Keep the workspace tab open until generation finishes. On Vercel, the workspace requests resumable initial generation. For staged projects using the default pipeline, a request saves the validated plan, each subsequent request saves one validated batch, and a final request assembles and checks the project. A 202 response carries a one-use cursor and batch counts. The browser sends the cursor with the same client request ID. Only the owner can continue. Completed files remain unchanged until all final checks pass.

Each request must fit the function duration. The model call limit still applies across saved batches. A slow individual batch or final review can still time out. Retry after a transient batch failure or an expired lease to reuse the saved prefix. A changed brief invalidates that prefix. Cancellation discards it. Local generation, follow-ups, single-response projects and the optional separate integration pipeline keep their existing request behavior.

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.
