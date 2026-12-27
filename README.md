# @local/decision-model

Standalone DSH plugin for shared decision model profiles. Run bun install, bun run check and bun run pack to create artifacts/local-decision-model-0.1.0.tgz. Install the archive in DSH, then open Settings → Models → Decision models.

## Storage and migration

The active DSH profile directory contains decision-model.settings.json (mode 0600). Managed keys live in the credential provider at decision-model/<profileId>; environment references use the mounted provider, or process.env when there is none. Use trusted endpoints only. Connectivity tests send a short greeting and one question to the saved endpoint, never session data.

At startup, each recognized legacy file is imported without editing the original. Decision Review keys may also come from its managed credential records. Unverified imports remain pending and retry in place when storage mounts or on restart. A completed receipt records the mapping, verified keys and suggested binding and prevents repeated imports even after the user deletes a profile. Legacy files may still contain plaintext keys. Importing settings does not update the consumer plugins themselves.

## Consumer integration

Register the slot in the consumer's Cordis lifecycle. Use the IDs decision-review and ptc-tool-discovery for their respective migrated selections.

```ts
ctx.inject(['decisionModel'], scope => {
  const service = scope.decisionModel
  scope.effect(() => service.registerSlot({
    id: 'example', packageName: '@local/example',
    label: { en: 'Example', zh: '示例' },
    supportedProtocols: ['openai-decisions', 'google-decisions'],
  }))
  // In the consumer's request handler: await service.resolveSlot('example')
})
```

Resolve on demand. A shared result contains private key material and headers: do not log it or send it to the browser. A custom result delegates to the plugin. Handle unavailable explicitly; deleting an explicitly selected profile does not silently redirect its consumers to another endpoint. Use getPublicSnapshot() for configuration surfaces and onChange() to invalidate cached settings.
