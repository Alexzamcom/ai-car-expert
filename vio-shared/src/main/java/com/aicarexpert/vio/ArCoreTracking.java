package com.aicarexpert.vio;

import com.google.ar.core.Camera;
import com.google.ar.core.CameraConfig;
import com.google.ar.core.CameraConfigFilter;
import com.google.ar.core.Config;
import com.google.ar.core.Session;
import java.util.Comparator;
import java.util.EnumSet;

final class ArCoreTracking {
    private ArCoreTracking() {}

    static void configure(Session session, boolean lite) {
        CameraConfigFilter filter = new CameraConfigFilter(session)
                .setFacingDirection(CameraConfig.FacingDirection.BACK);
        if (lite) {
            filter.setTargetFps(EnumSet.of(CameraConfig.TargetFps.TARGET_FPS_30));
            filter.setDepthSensorUsage(EnumSet.of(CameraConfig.DepthSensorUsage.DO_NOT_USE));
            session.getSupportedCameraConfigs(filter).stream()
                    .min(Comparator.comparingLong(c -> (long)c.getTextureSize().getWidth() * c.getTextureSize().getHeight()))
                    .ifPresent(session::setCameraConfig);
        }
        Config config = new Config(session);
        config.setPlaneFindingMode(Config.PlaneFindingMode.DISABLED);
        config.setLightEstimationMode(Config.LightEstimationMode.DISABLED);
        config.setDepthMode(Config.DepthMode.DISABLED);
        config.setInstantPlacementMode(Config.InstantPlacementMode.DISABLED);
        config.setUpdateMode(Config.UpdateMode.BLOCKING);
        session.configure(config);
    }

    static Odometry.Pose pose(Camera camera, long ns) {
        var physical = camera.getPose();
        float[] forward = physical.getZAxis();
        double yaw = Math.hypot(forward[0], forward[2]) >= .45
                ? Math.toDegrees(Math.atan2(-forward[0], forward[2])) : Double.NaN;
        return new Odometry.Pose(ns, physical.tx(), physical.ty(), physical.tz(), yaw);
    }
}
