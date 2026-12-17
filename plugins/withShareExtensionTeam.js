// expo-sharing's plugin creates the share-extension target with automatic
// signing but no development team, so Xcode archive fails with "Signing
// for expo-sharing-extension requires a development team". Stamp the
// CravePing team (and a human display name) onto the extension target
// on every prebuild.
const { withXcodeProject } = require('@expo/config-plugins');

const TEAM_ID = 'F834DPWX5U';

module.exports = (config) =>
  withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    const configurations = project.pbxXCBuildConfigurationSection();
    for (const key of Object.keys(configurations)) {
      const buildSettings = configurations[key]?.buildSettings;
      if (!buildSettings) continue;
      const bundleId = String(buildSettings.PRODUCT_BUNDLE_IDENTIFIER ?? '');
      if (bundleId.includes('ShareExtension')) {
        buildSettings.DEVELOPMENT_TEAM = TEAM_ID;
        buildSettings.INFOPLIST_KEY_CFBundleDisplayName = '"CravePing"';
      }
    }
    return cfg;
  });
