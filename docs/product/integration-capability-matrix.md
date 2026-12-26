# Integration capability matrix

Moved. How far each connection method is proven is in [CAPABILITIES.md](../CAPABILITIES.md#connect-and-capture). What onboarding offers is `lib/studio/connectMethods.ts`; a test keeps the two in agreement.

A connected agent's own profile (observation, tool calls, replay, checkpoints and so on) is derived from its recorded runs by `lib/studio/capabilityProfile.ts`. It describes that agent, not Reeprov.
