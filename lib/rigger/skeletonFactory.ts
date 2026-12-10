/**
 * lib/rigger/skeletonFactory.ts
 *
 * Factory pattern for creating skeletons by `ExportTarget`.
 * Supported targets delegate to `buildTPoseSkeleton`; unsupported targets
 * use `EmptySkeletonBuilder` and return `null` from `build()`.
 */

import {
  buildTPoseSkeleton,
  type BuiltSkeleton,
} from '@/lib/rigger/vrmSkeleton';
import {
  EXPORT_TARGETS,
  type ExportTarget,
} from '@/lib/rigger/engineProfiles';

export type BuildSkeletonOptions = Parameters<typeof buildTPoseSkeleton>[0];

export interface SkeletonBuilder {
  readonly type: ExportTarget;
  readonly supported: boolean;
  build(options?: BuildSkeletonOptions): BuiltSkeleton | null;
}

class Vrm1SkeletonBuilder implements SkeletonBuilder {
  readonly type: ExportTarget = 'vrm';
  readonly supported = true;

  build(options?: BuildSkeletonOptions): BuiltSkeleton {
    return buildTPoseSkeleton(options);
  }
}

class Ue5SkeletonBuilder implements SkeletonBuilder {
  readonly type: ExportTarget = 'ue5';
  readonly supported = true;

  build(options?: BuildSkeletonOptions): BuiltSkeleton {
    return buildTPoseSkeleton(options);
  }
}

class MecanimSkeletonBuilder implements SkeletonBuilder {
  readonly type: ExportTarget = 'unity';
  readonly supported = true;

  build(options?: BuildSkeletonOptions): BuiltSkeleton {
    return buildTPoseSkeleton(options);
  }
}

class EmptySkeletonBuilder implements SkeletonBuilder {
  readonly supported = false;

  constructor(readonly type: ExportTarget) {}

  build(): BuiltSkeleton | null {
    return null;
  }
}

const BUILDERS: Readonly<Record<ExportTarget, SkeletonBuilder>> = {
  vrm: new Vrm1SkeletonBuilder(),
  vrm0: new EmptySkeletonBuilder('vrm0'),
  ue5: new Ue5SkeletonBuilder(),
  unity: new MecanimSkeletonBuilder(),
  rigify: new EmptySkeletonBuilder('rigify'),
  mocap: new EmptySkeletonBuilder('mocap'),
  'non-humanoid': new EmptySkeletonBuilder('non-humanoid'),
};

export const SkeletonFactory = {
  getBuilder(type: ExportTarget): SkeletonBuilder {
    return BUILDERS[type] ?? BUILDERS.vrm;
  },

  isSupported(type: ExportTarget): boolean {
    return this.getBuilder(type).supported;
  },

  create(type: ExportTarget, options?: BuildSkeletonOptions): BuiltSkeleton | null {
    return this.getBuilder(type).build(options);
  },

  listTypes(): readonly ExportTarget[] {
    return EXPORT_TARGETS;
  },
};
