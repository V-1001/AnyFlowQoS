"use strict";
(() => {
  const detectors = ["auto", "bulk"];
  const list = value => Array.isArray(value) ? value : [];
  const union = (left, right) => [...new Set([...list(left), ...list(right)])];
  const macUnion = (left, right) => [...new Set([...list(left), ...list(right)].map(mac => mac.toLowerCase()))];

  window.afqMigrateDetectorScopes = function(state) {
    if (!state || typeof state !== "object") return false;
    // Snapshot the inherited scope before migrating Auto. Bulk has its own Never list.
    const inheritBulk = state.bulkScope == null && !Array.isArray(state.bulkDeviceGroups) && !Array.isArray(state.bulkDevices);
    const legacy = detectors.map(detector => {
      const source = detector === "bulk" && inheritBulk ? "auto" : detector;
      return { detector, mode: state[source+"Scope"], groups: state[source+"DeviceGroups"], devices: state[source+"Devices"] };
    });
    let changed = false;
    for (const { detector, mode, groups, devices } of legacy) {
      if (mode !== "exclude") continue;
      state[detector+"NeverGroups"] = union(state[detector+"NeverGroups"], groups);
      state[detector+"NeverDevices"] = macUnion(state[detector+"NeverDevices"], devices);
      state[detector+"Scope"] = "all";
      state[detector+"DeviceGroups"] = [];
      state[detector+"Devices"] = [];
      changed = true;
    }
    return changed;
  };

  // Backup routerSettings and /config readbacks store flattened MACs instead of group IDs.
  window.afqMigrateDetectorGlobal = function(global) {
    const result = { ...global };
    for (const detector of detectors) {
      const inherited = detector === "bulk" && global.bulk_scope == null;
      const source = inherited ? "auto" : detector;
      if (global[source+"_scope"] !== "exclude") continue;
      result[detector+"_scope"] = "all";
      result[detector+"_never_device"] = macUnion(global[detector+"_never_device"], global[detector+"_device"] ?? global[source+"_device"]);
      result[detector+"_device"] = [];
      if (detector === "auto" && "auto_limit" in global) result.auto_limit = false;
      if (inherited) {
        for (const suffix of ["exclude", "skip_vpn"]) {
          if (global["bulk_"+suffix] == null && global["auto_"+suffix] != null)
            result["bulk_"+suffix] = global["auto_"+suffix];
        }
      }
    }
    return result;
  };
})();
