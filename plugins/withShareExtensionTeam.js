// expo-sharing's plugin creates the share-extension target with automatic
// signing but no development team, so Xcode archive fails with "Signing
// for expo-sharing-extension requires a development team". Same for
// expo-live-activity's widget extension (DEVELOPMENT_TEAM commented out
// in its plugin). Stamp the CravePing team onto both extension targets
// on every prebuild, and force NSSupportsLiveActivitiesFrequentUpdates
// (navigation app: frequent Live Activity updates are the point; the
// expo-live-activity plugin hard-codes it to false).
const { withXcodeProject, withInfoPlist } = require('@expo/config-plugins');

const TEAM_ID = 'F834DPWX5U';

module.exports = (config) => {
  config = withInfoPlist(config, (cfg) => {
    cfg.modResults.NSSupportsLiveActivities = true;
    cfg.modResults.NSSupportsLiveActivitiesFrequentUpdates = true;
    return cfg;
  });
  return withXcodeProject(config, (cfg) => {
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
      if (bundleId.includes('.LiveActivity')) {
        buildSettings.DEVELOPMENT_TEAM = TEAM_ID;
        buildSettings.CODE_SIGN_STYLE = 'Automatic';
      }
    }
    return cfg;
  });
};
