# Connect example — custom TypeScript agent

Equivalent independently implemented agent using the TypeScript SDK sources in this repository.

## Install

Published package:

```bash
npm install @reeprov/client
```

This example imports the in-repo client so it runs without a registry publish:

```bash
node --experimental-strip-types examples/connect/typescript-agent/agent.ts
```

## Configure

```bash
export REEPROV_URL=http://127.0.0.1:3000
export REEPROV_PROJECT_ID=connect-typescript-agent
export REEPROV_INGEST_KEY=ree_live_...
```

## Run

```bash
node --experimental-strip-types examples/connect/typescript-agent/agent.ts
node --experimental-strip-types examples/connect/typescript-agent/agent.ts --fail
```
