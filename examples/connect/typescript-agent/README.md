# Connect example — custom TypeScript agent

Equivalent independently implemented agent using the TypeScript SDK.

## Install

In your own project directory, with `agent.ts` copied into it:

```bash
npm install @reeprov/client
```

The example works with the published 0.1.0-beta.1 and with the version in `packages/client-typescript`.

## Configure

```bash
export REEPROV_URL=http://127.0.0.1:3000
export REEPROV_PROJECT_ID=connect-typescript-agent
export REEPROV_INGEST_KEY=ree_live_...
```

## Run

```bash
node --experimental-strip-types agent.ts
node --experimental-strip-types agent.ts --fail
```
