/**
 * Parses and compares versions using SemVer 2.0 rules.
 * As an extension to the standard, missing minor and patch numbers default to zero,
 * including versions with suffixes: "4-beta.1" is treated as "4.0.0-beta.1".
 *
 * See the {@link https://semver.org/ | SemVer 2.0 specification},
 * especially section 11 for version comparison rules.
 */
export class SemanticVersion {
  // (?![\s\S]) requires the absolute end, unlike $ which also accepts a final newline.
  private static readonly pattern = /^(0|[1-9][0-9]*)(?:\.(0|[1-9][0-9]*)(?:\.(0|[1-9][0-9]*))?)?(?:-((?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?![\s\S])/;

  private constructor(
    // Major, minor and patch components, e.g. "4.2" becomes ["4", "2", "0"].
    private readonly components: string[],
    // Dot-separated pre-release identifiers, e.g. "beta.1" becomes ["beta", "1"];
    // empty for a release without a pre-release suffix.
    private readonly prerelease: string[]
  ) {}

  public static parse(value: unknown): SemanticVersion | undefined {
    if (typeof value !== 'string') return undefined;
    const match = SemanticVersion.pattern.exec(value);
    if (!match) return undefined;
    return new SemanticVersion(
      [match[1], match[2] ?? '0', match[3] ?? '0'],
      match[4] ? match[4].split('.') : []
    );
  }

  public static parseList(value: string): SemanticVersion[] | undefined {
    try {
      const values: unknown = JSON.parse(value);
      if (!Array.isArray(values) || values.length === 0) return undefined;
      const versions: SemanticVersion[] = [];
      for (const item of values) {
        const version = SemanticVersion.parse(item);
        if (!version) return undefined;
        versions.push(version);
      }
      return versions;
    } catch {
      return undefined;
    }
  }

  private static compareText(left: string, right: string): number {
    return left === right ? 0 : left < right ? -1 : 1;
  }

  private static compareNumber(left: string, right: string): number {
    // Parsed numbers have no leading zeroes. Avoid Number's precision limit.
    return Math.sign(left.length - right.length) || SemanticVersion.compareText(left, right);
  }

  /**
   * Compares this version with another version to determine which is greater.
   *
   * @param other The non-null, parsed version to compare against.
   * @returns A negative number if this version is smaller than other,
   * zero if they are equal, or a positive number if this version is greater than other.
   *
   * Build metadata does not affect precedence: 1.0.0+build.1 and 1.0.0+build.2 compare equally.
   */
  public compareTo(other: SemanticVersion): number {
    // Compare major, minor and patch numerically, in that order. The first difference wins:
    // 2.0.0 > 1.99.99, 1.10.0 > 1.9.99, and 1.2.4 > 1.2.3.
    // Parsed numeric components have no leading zeroes, so compareNumber can compare them
    // without converting to a JavaScript number or risking precision loss or numeric overflow.
    for (let i = 0; i < this.components.length; i++) {
      const result = SemanticVersion.compareNumber(this.components[i], other.components[i]);
      if (result !== 0) return result;
    }

    // With identical major/minor/patch components, a release without a pre-release suffix
    // has higher precedence than a pre-release: 1.0.0 > 1.0.0-beta.
    // Number converts true to 1 and false to 0; if neither has a suffix, both are 1 and equal.
    if (this.prerelease.length === 0 || other.prerelease.length === 0) {
      return Number(this.prerelease.length === 0) - Number(other.prerelease.length === 0);
    }
    // Both versions have pre-release suffixes. Compare their dot-separated identifiers
    // from left to right, stopping at the first difference (e.g. "beta.2" => ["beta", "2"]).
    for (let i = 0; i < Math.min(this.prerelease.length, other.prerelease.length); i++) {
      const left = this.prerelease[i];
      const right = other.prerelease[i];
      const leftNumeric = /^[0-9]+$/.test(left);
      const rightNumeric = /^[0-9]+$/.test(right);
      // Two numeric identifiers compare numerically: beta.2 < beta.10.
      // A numeric identifier has lower precedence than a non-numeric one: 1 < alpha.
      // Two non-numeric identifiers compare by ordinal character order, case-sensitively:
      // alpha < beta and A < a. Parsing restricts identifiers to ASCII letters, digits and '-'.
      const result = leftNumeric && rightNumeric ? SemanticVersion.compareNumber(left, right)
        : leftNumeric !== rightNumeric ? (leftNumeric ? -1 : 1)
        : SemanticVersion.compareText(left, right);
      if (result !== 0) return result;
    }
    // All shared identifiers are equal. The longer suffix has higher precedence:
    // 1.0.0-alpha < 1.0.0-alpha.1. Equal lengths mean equal version precedence.
    return Math.sign(this.prerelease.length - other.prerelease.length);
  }
}
