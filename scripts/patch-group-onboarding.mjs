// Attach onboarding to the same channel and lifecycle as supplemental group routing.
export function applyGroupOnboardingPatch(source, { production = false } = {}) {
  const replaceOnce = (label, before, after) => {
    const index = source.indexOf(before);
    if (index < 0 || source.indexOf(before, index + before.length) !== -1) {
      throw new Error(`Group onboarding ${label} anchor mismatch.`);
    }
    source = source.slice(0, index) + after + source.slice(index + before.length);
  };

  const modulePrefix = production ? './' : '__DESKTOP_MODULES__/';
  const runtimeImport = `import { createSupplementalGroupRuntime } from "${modulePrefix}supplemental-group-runtime.mjs";`;
  replaceOnce('import', runtimeImport,
    `${runtimeImport}\nimport { installGroupOnboarding } from "${modulePrefix}group-onboarding.mjs";`);

  if (!production) {
    const configImport = `import { supplementalGroupRegistryPath, configuredDesktopThreadId } from "${modulePrefix}config.mjs";`;
    replaceOnce('config import', configImport,
      configImport.replace('configuredDesktopThreadId }', 'configuredDesktopThreadId, desktopControlPath }'));
  }

  const registryPath = production ? 'supplementalGroups.registryPath' : 'supplementalGroupRegistryPath()';
  const controlPath = production ? 'desktopDispatcher.controlPath' : 'desktopControlPath()';
  const anchorThreadId = production ? '() => desktopDispatcher.anchorThreadId' : 'configuredDesktopThreadId()';
  const connect = '  await channel.connect();\n  supplementalGroups.setChannel(channel);';
  replaceOnce('connect', connect, `  const closeGroupOnboarding = installGroupOnboarding({
    channel,
    runtime: supplementalGroups,
    registryPath: ${registryPath},
    anchorControlPath: ${controlPath},
    anchorThreadId: ${anchorThreadId},
    identityReady: supplementalIdentityReady,
    isOwnerVerified: () => controls.ownerRefreshState === "ok",
    logger: (event) => log.info("group-onboarding", event.event, event),
  });
${connect}`);

  const runtimeClose = '      await supplementalGroups.close().catch(';
  replaceOnce('close', runtimeClose,
    `      await closeGroupOnboarding().catch(() => log.warn("group-onboarding", "close-failed"));
${runtimeClose}`);
  return source;
}
