const { withAppBuildGradle } = require('@expo/config-plugins');

const PLUGIN_MARKER = '// [triproom:withReleaseAndroidConfig]';
const IMPORT_LINE = 'import com.android.build.api.variant.FilterConfiguration';

/**
 * Local Expo config plugin for Trip Room Android release builds:
 * 1. Configures ABI splits for armeabi-v7a and arm64-v8a (universalApk false).
 * 2. Computes per-ABI versionCode using AGP 8+/9+ androidComponents API:
 *      armeabi-v7a = baseVersionCode * 10 + 1
 *      arm64-v8a   = baseVersionCode * 10 + 2
 *    where baseVersionCode comes from -PtriproomVersionCode / ANDROID_VERSION_CODE / defaultConfig.
 * 3. Configures release signing strictly from environment variables (never falls back to debug
 *    when TRIPROOM_REQUIRE_RELEASE_SIGNING=true).
 */
function withReleaseAndroidConfig(config) {
  return withAppBuildGradle(config, (modConfig) => {
    if (modConfig.modResults.language !== 'groovy') {
      throw new Error(
        `[withReleaseAndroidConfig] Expected Groovy build.gradle, received ${modConfig.modResults.language}.`
      );
    }

    let contents = modConfig.modResults.contents;

    if (contents.includes(PLUGIN_MARKER)) {
      return modConfig;
    }

    if (!contents.includes(IMPORT_LINE)) {
      contents = `${IMPORT_LINE}\n${contents}`;
    }

    const signingConfigsAnchor = '    signingConfigs {';
    if (!contents.includes(signingConfigsAnchor)) {
      throw new Error(
        '[withReleaseAndroidConfig] Could not find "signingConfigs {" block in android/app/build.gradle.'
      );
    }

    // Declare env variables BEFORE signingConfigs so both signingConfigs.release
    // and buildTypes.release can reference them cleanly in Groovy scope.
    const signingVarsAndConfigBlock = `    ${PLUGIN_MARKER}
    def triproomStoreFile = System.getenv("TRIPROOM_UPLOAD_STORE_FILE")
    def triproomStorePassword = System.getenv("TRIPROOM_UPLOAD_STORE_PASSWORD")
    def triproomKeyAlias = System.getenv("TRIPROOM_UPLOAD_KEY_ALIAS")
    def triproomKeyPassword = System.getenv("TRIPROOM_UPLOAD_KEY_PASSWORD")
    def triproomHasReleaseSigning = (
        triproomStoreFile && !triproomStoreFile.trim().isEmpty() &&
        triproomStorePassword && !triproomStorePassword.trim().isEmpty() &&
        triproomKeyAlias && !triproomKeyAlias.trim().isEmpty() &&
        triproomKeyPassword && !triproomKeyPassword.trim().isEmpty()
    )
    def triproomRequireReleaseSigning = "true".equalsIgnoreCase(System.getenv("TRIPROOM_REQUIRE_RELEASE_SIGNING"))

    if (triproomRequireReleaseSigning && !triproomHasReleaseSigning) {
        throw new GradleException("TRIPROOM_REQUIRE_RELEASE_SIGNING=true but one or more TRIPROOM_UPLOAD_* signing variables are missing.")
    }

    signingConfigs {
        release {
            if (triproomHasReleaseSigning) {
                storeFile file(triproomStoreFile)
                storePassword triproomStorePassword
                keyAlias triproomKeyAlias
                keyPassword triproomKeyPassword
            }
        }`;

    contents = contents.replace(signingConfigsAnchor, signingVarsAndConfigBlock);

    const buildTypesAnchor = '    buildTypes {';
    const buildTypesIndex = contents.indexOf(buildTypesAnchor);
    if (buildTypesIndex === -1) {
      throw new Error(
        '[withReleaseAndroidConfig] Could not find "buildTypes {" block in android/app/build.gradle.'
      );
    }

    // Inject ABI splits immediately before buildTypes.
    const splitsBlock = `    splits {
        abi {
            enable true
            reset()
            include "armeabi-v7a", "arm64-v8a"
            universalApk false
        }
    }

    buildTypes {`;
    contents =
      contents.slice(0, buildTypesIndex) +
      splitsBlock +
      contents.slice(buildTypesIndex + buildTypesAnchor.length);

    // Replace signingConfig strictly inside buildTypes.release (never buildTypes.debug!).
    const afterBuildTypesIndex = contents.indexOf(buildTypesAnchor);
    const beforeBuildTypes = contents.slice(0, afterBuildTypesIndex);
    let buildTypesAndAfter = contents.slice(afterBuildTypesIndex);

    const releaseBlockRegex = /(        release\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/;
    if (!releaseBlockRegex.test(buildTypesAndAfter)) {
      throw new Error(
        '[withReleaseAndroidConfig] Could not find "signingConfig signingConfigs.debug" inside buildTypes.release.'
      );
    }
    buildTypesAndAfter = buildTypesAndAfter.replace(
      releaseBlockRegex,
      '$1signingConfig = (triproomHasReleaseSigning || triproomRequireReleaseSigning) ? signingConfigs.release : signingConfigs.debug'
    );
    contents = beforeBuildTypes + buildTypesAndAfter;

    const versionCodeBlock = `
${PLUGIN_MARKER}:versionCode
def triproomAbiOffsets = ['armeabi-v7a': 1, 'arm64-v8a': 2]
def triproomVersionCodeProp = project.findProperty('triproomVersionCode') ?: System.getenv('ANDROID_VERSION_CODE')

androidComponents {
    onVariants(selector().all()) { variant ->
        variant.outputs.each { output ->
            def abiFilter = output.filters.find {
                it.filterType == FilterConfiguration.FilterType.ABI
            }
            def abiName = abiFilter ? abiFilter.identifier : null
            def abiOffset = triproomAbiOffsets.get(abiName)
            if (abiOffset != null) {
                def baseCode = triproomVersionCodeProp
                    ? triproomVersionCodeProp.toString().toInteger()
                    : (output.versionCode.orNull ?: 1)
                output.versionCode.set(baseCode * 10 + abiOffset)
            }
        }
    }
}
`;

    contents = `${contents}\n${versionCodeBlock}`;
    modConfig.modResults.contents = contents;
    return modConfig;
  });
}

module.exports = withReleaseAndroidConfig;
