// A distribution export can be eligible for the App Store and already in internal testing.
// Only Apple's state for this specific build establishes that testers can use it.
export async function confirmTesting(read, release) {
  const match = /^(\d{1,5}\.\d{1,5}\.\d{1,5})\+([1-9]\d{0,9})$/.exec(release);
  if (!match) throw new Error("Enter the iOS version and build as version+build");
  const [, version, number] = match;
  const bundle = "io.educup.os";
  const apps = await read(`/v1/apps?filter[bundleId]=${bundle}&fields[apps]=bundleId`);
  const app = apps.data[0];
  if (apps.data.length !== 1 || app.attributes.bundleId !== bundle || !/^\d+$/.test(app.id)) {
    throw new Error("Could not identify EducUp OS in App Store Connect");
  }

  const result = await read(
    `/v1/builds?filter[app]=${app.id}&filter[version]=${number}&filter[preReleaseVersion.version]=${version}` +
      "&filter[preReleaseVersion.platform]=IOS&include=preReleaseVersion,buildBetaDetail",
  );
  if (result.data.length !== 1 || result.links?.next) throw new Error("Expected one matching iOS build");
  const build = result.data[0];
  const related = (name, type) => {
    const ref = build.relationships?.[name]?.data;
    if (ref?.id && ref.type === type) {
      return result.included?.find((item) => item.type === type && item.id === ref.id)?.attributes;
    }
  };
  const train = related("preReleaseVersion", "preReleaseVersions");
  if (train?.platform !== "IOS" || train.version !== version || build.attributes.version !== number) {
    throw new Error("Apple did not confirm the requested iOS version and build");
  }
  const { processingState, buildAudienceType, expired } = build.attributes;
  const internal = related("buildBetaDetail", "buildBetaDetails")?.internalBuildState;
  const state = [buildAudienceType, processingState, internal].map((s) => (/^[A-Z_]{1,64}$/.test(s) ? s : "UNKNOWN"));
  const summary = `EducUp OS ${version} (${number}) — ${state.join(" / ")}`;
  if (expired !== false || processingState !== "VALID" || internal !== "IN_BETA_TESTING") {
    throw new Error(`${summary} — internal testing unconfirmed${expired ? " (expired)" : ""}`);
  }
  return summary;
}
