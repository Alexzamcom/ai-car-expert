package com.aicarexpert.vio;

/** Application-local, metric samples. Camera orientation is relative to the mount at startup. */
final class Odometry {
    record Pose(long ns, double x, double y, double z, double yaw) {}
    record Sample(long ns, double coveredM, Double speedMps, Boolean stopped, Double headingDeg,
                  Double turnDeg, String quality, int gaps, String reason) {}

    private static final long WINDOW = 500_000_000L;
    private static final long MAX_FRAME_GAP = 400_000_000L;
    private static final double STOP_SPEED = .24;
    private static final double MAX_SPEED = 65;
    private Pose window, previous;
    private double covered, speed, heading, rotation, priorSpeed;
    private int stable, still, quietTurn, gaps;
    private boolean continuousHeading = true, calibrated, moving;

    Sample update(Pose pose) {
        if (!Double.isFinite(pose.x) || !Double.isFinite(pose.y) || !Double.isFinite(pose.z)
                || !Double.isFinite(pose.yaw)) return unavailable(pose.ns, "invalid_pose");
        if (previous != null) {
            long dt = pose.ns - previous.ns;
            double elapsed = dt / 1e9;
            if (dt == 0) return null;
            if (dt < 0 || dt > MAX_FRAME_GAP) return unavailable(pose.ns, "frame_gap");
            if (Math.hypot(pose.x - previous.x, pose.z - previous.z) > .3 + MAX_SPEED * elapsed
                    || Math.abs(pose.y - previous.y) > .45 + elapsed * 12
                    || Math.abs(delta(previous.yaw, pose.yaw)) > 8 + elapsed * 180) {
                return unavailable(pose.ns, "pose_jump");
            }
        }
        previous = pose;
        if (window == null) {
            window = pose;
            calibrated = true;
            return unknown(pose.ns, "acquiring");
        }
        if (pose.ns - window.ns < WINDOW) return null;
        double dt = (pose.ns - window.ns) / 1e9;
        double distance = Math.hypot(pose.x - window.x, pose.z - window.z);
        double estimate = distance / dt;
        double yaw = delta(window.yaw, pose.yaw);
        window = pose;
        if (estimate > MAX_SPEED || (stable > 0 && Math.abs(estimate - priorSpeed) > 2 + 12 * dt))
            return unavailable(pose.ns, "speed_outlier");
        priorSpeed = estimate;
        boolean stopped = estimate < STOP_SPEED && Math.abs(yaw) < 2;
        still = stopped ? still + 1 : 0;
        stable++;
        if (!stopped) {
            covered += distance;
            speed = moving ? speed * .35 + estimate * .65 : estimate;
            moving = true;
        } else if (still >= 2) {
            speed = 0;
            moving = false;
        }
        if (!stopped) heading = delta(0, heading + yaw);
        Double event = null;
        if (estimate >= STOP_SPEED && Math.abs(yaw) >= 3) {
            rotation += yaw;
            quietTurn = 0;
        } else if (++quietTurn >= 2 && rotation != 0) {
            if (Math.abs(rotation) >= 15) event = rotation;
            rotation = 0;
        }
        return new Sample(pose.ns, covered, stopped && still < 2 ? null : speed, stopped && still < 2 ? null : still >= 2,
                continuousHeading ? heading : null, event,
                stable >= 3 ? "tracking" : "limited", gaps, continuousHeading ? "" : "course_gap");
    }

    Sample unavailable(long ns, String reason) {
        if (window != null) {
            gaps++;
            continuousHeading = !calibrated;
        }
        window = previous = null;
        still = stable = quietTurn = 0;
        speed = priorSpeed = rotation = 0;
        moving = false;
        return unknown(ns, reason);
    }

    private Sample unknown(long ns, String reason) {
        return new Sample(ns, covered, null, null, null, null, "unavailable", gaps, reason);
    }

    private static double delta(double from, double to) {
        return (to - from + 540) % 360 - 180;
    }
}
