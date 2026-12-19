// What a hook project declares for its bundled local modules: require of a bundle path returns that bundle's exports.
declare const __hooks: string;
declare function require(path: `${string}/lib/posts.js`): typeof import("./lib/posts.js");
declare function require(path: `${string}/lib/remote.js`): typeof import("./lib/remote.js");
declare function require(path: `${string}/lib/other.js`): typeof import("./lib/other.js");
declare function require(path: string): unknown;
