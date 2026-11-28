package com.aicarexpert.vio;

public final class ReplayTest {
    private static long time;
    private static Odometry.Sample pose(Odometry log, double x, double z, double heading) {
        time += 100_000_000;
        return log.update(new Odometry.Pose(time, x, 0, z, heading));
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        Odometry log = new Odometry();
        check(pose(log, 0, 0, 0).speedMps() == null, "No speed before acquiring");
        Odometry.Sample s = null;
        for (int i = 1; i <= 20; i++) s = pose(log, 0, -i * .8, 0);
        check(s != null && Math.abs(s.coveredM() - 16) < .01 && Math.abs(s.speedMps() - 8) < .01,
                "Straight path at 8 m/s");
        check(s.headingDeg() == 0 && s.quality().equals("tracking"), "Initial course and stable tracking");

        boolean turned = false;
        for (int i = 1; i <= 10; i++) {
            double radians = Math.toRadians(i * 9);
            s = pose(log, 5 * (1 - Math.cos(radians)), -16 - 5 * Math.sin(radians), i * 9);
        }
        check(s.headingDeg() != null && Math.abs(s.headingDeg() - 90) < .01, "90-degree right turn");
        for (int i = 1; i <= 10; i++) {
            s = pose(log, 5 + i * .8, -21, 90);
            if (s != null && s.turnDeg() != null) turned = Math.abs(s.turnDeg() - 90) < .01;
        }
        check(turned, "Turn event after the turn stabilizes");
        double beforeStop = s.coveredM();
        for (int i = 1; i <= 15; i++) s = pose(log, 13 + .008 * (i % 2), -21, 90);
        check(Boolean.TRUE.equals(s.stopped()) && s.speedMps() == 0 && s.coveredM() == beforeStop, "Stationary jitter");

        s = log.unavailable(time += 700_000_000, "insufficient_features");
        check(s.speedMps() == null && s.headingDeg() == null && s.gaps() == 1, "Tracking gap");
        for (int i = 0; i <= 10; i++) s = pose(log, 220 + i * .8, 300, -90);
        check(s.coveredM() < beforeStop + 9 && s.headingDeg() == null && !s.stopped(), "No bridge through gap");
        s = pose(log, 900, 900, 90);
        check(s.quality().equals("unavailable") && s.reason().equals("pose_jump"), "Reject jump");
        double distance = s.coveredM();
        for (int i = 0; i <= 10; i++) s = pose(log, 900, 900, 90);
        check(s.coveredM() == distance && Boolean.TRUE.equals(s.stopped()), "Do not add rejected displacement");

        log = new Odometry();
        pose(log, 0, 0, 179);
        for (int i = 1; i <= 5; i++) s = pose(log, i * .15, 0, -179);
        check(s.headingDeg() == 2, "Course wraps across ±180 degrees");
        System.out.println("Straight, speed, turn, stop, stale frames, recovery and wrap OK");
    }
}
