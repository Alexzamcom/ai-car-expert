package com.aicarexpert.vio;

import android.content.Context;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.os.BatteryManager;
import android.os.Handler;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.google.ar.core.Session;
import com.google.ar.core.TrackingState;
import java.util.function.Consumer;
import org.json.JSONObject;

/** Runs the prototype estimator without drawing a preview or copying camera images. */
final class VioCapture {
    private final Handler handler;
    private final Context context;
    private final Consumer<JSObject> sink;
    private final Consumer<String> failure;
    private final Odometry odometry = new Odometry();
    private final Telemetry telemetry;
    private final PowerManager power;
    private final BatteryManager battery;
    private Session session;
    private boolean resumed;
    private volatile boolean closing;
    private EGLDisplay display = EGL14.EGL_NO_DISPLAY;
    private EGLContext gl = EGL14.EGL_NO_CONTEXT;
    private EGLSurface surface = EGL14.EGL_NO_SURFACE;
    private long lastFrame, lastSample, lastFrameWall, fpsStart, lastPowerCheck;
    private int frames;
    private double fps;

    VioCapture(Context context, Handler handler, Consumer<JSObject> sink, Consumer<String> failure) {
        this.context = context;
        this.sink = sink;
        this.failure = failure;
        telemetry = new Telemetry(context);
        power = context.getSystemService(PowerManager.class);
        battery = context.getSystemService(BatteryManager.class);
        this.handler = handler;
    }

    void start() {
        handler.post(() -> {
            if (closing) return;
            try {
                String restriction = powerRestriction();
                if (restriction != null) {
                    fail(restriction);
                    return;
                }
                createSurface();
                session = new Session(context);
                ArCoreTracking.configure(session, true);
                int[] textures = new int[1];
                GLES20.glGenTextures(1, textures, 0);
                GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textures[0]);
                GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
                GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
                GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
                GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
                session.resume();
                resumed = true;
                session.setCameraTextureName(textures[0]);
                lastFrameWall = fpsStart = SystemClock.elapsedRealtime();
                handler.post(this::update);
            } catch (Exception e) {
                fail("arcore_" + e.getClass().getSimpleName());
            }
        });
    }

    private void createSurface() {
        display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
        if (!EGL14.eglInitialize(display, new int[2], 0, new int[2], 0)) throw new IllegalStateException("eglInitialize");
        int end = EGL14.EGL_NONE;
        int[] attributes = { EGL14.EGL_SURFACE_TYPE, EGL14.EGL_PBUFFER_BIT,
                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT, end };
        EGLConfig[] configs = new EGLConfig[1];
        int[] count = new int[1];
        if (!EGL14.eglChooseConfig(display, attributes, 0, configs, 0, 1, count, 0) || count[0] == 0)
            throw new IllegalStateException("eglChooseConfig");
        gl = EGL14.eglCreateContext(display, configs[0], EGL14.EGL_NO_CONTEXT,
                new int[]{EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, end}, 0);
        surface = EGL14.eglCreatePbufferSurface(display, configs[0],
                new int[]{EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, end}, 0);
        if (!EGL14.eglMakeCurrent(display, surface, surface, gl)) throw new IllegalStateException("eglMakeCurrent");
    }

    private void update() {
        if (closing) return;
        try {
            long now = SystemClock.elapsedRealtime();
            if (now - lastPowerCheck >= 1000) {
                lastPowerCheck = now;
                String restriction = powerRestriction();
                if (restriction != null) {
                    fail(restriction);
                    return;
                }
            }
            var frame = session.update();
            long ns = frame.getTimestamp();
            if (ns != 0 && ns != lastFrame) {
                lastFrameWall = now;
                lastFrame = ns;
                frames++;
                if (now - fpsStart >= 1000) {
                    fps = 1000.0 * frames / (now - fpsStart);
                    frames = 0;
                    fpsStart = now;
                }
                var camera = frame.getCamera();
                var pose = camera.getTrackingState() == TrackingState.TRACKING ? ArCoreTracking.pose(camera, ns) : null;
                var sample = pose == null ? odometry.unavailable(ns, camera.getTrackingFailureReason().name()) : odometry.update(pose);
                if (sample != null && (!sample.quality().equals("unavailable") || now - lastSample >= 450)) {
                    lastSample = now;
                    emit(sample, pose, telemetry.read(fps), now);
                }
            } else if (now - lastFrameWall >= 2500) {
                fail("camera_stalled");
                return;
            }
            handler.postDelayed(this::update, 8);
        } catch (Exception e) {
            fail("arcore_" + e.getClass().getSimpleName());
        }
    }

    private String powerRestriction() {
        var metrics = telemetry.read(fps);
        if (power.getCurrentThermalStatus() >= PowerManager.THERMAL_STATUS_SEVERE
                || metrics.batteryC() != null && metrics.batteryC() >= 43) return "thermal";
        int capacity = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        if (power.isPowerSaveMode() || capacity >= 0 && capacity <= 15) return "battery";
        return null;
    }

    private void emit(Odometry.Sample sample, Odometry.Pose pose, Telemetry.Metrics metrics, long now) {
        JSObject data = new JSObject();
        data.put("at", now);
        data.put("distanceM", sample.coveredM());
        data.put("speedMps", nullable(sample.speedMps()));
        data.put("turnDeg", nullable(sample.turnDeg()));
        data.put("stopped", nullable(sample.stopped()));
        data.put("headingDeg", nullable(sample.headingDeg()));
        data.put("quality", sample.quality());
        data.put("reason", sample.reason());
        data.put("gaps", sample.gaps());
        data.put("fps", fps);
        data.put("cpuPct", metrics.cpu());
        data.put("memoryMiB", metrics.pssMiB());
        data.put("thermal", metrics.thermal());
        data.put("batteryC", nullable(metrics.batteryC()));
        int current = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW);
        data.put("batteryCurrentMa", current == Integer.MIN_VALUE ? JSONObject.NULL : (Object) (current / 1000.0));
        if (pose != null && Double.isFinite(pose.yaw())) {
            JSObject rawPose = new JSObject();
            rawPose.put("xM", pose.x());
            rawPose.put("yM", pose.y());
            rawPose.put("zM", pose.z());
            rawPose.put("yawDeg", pose.yaw());
            data.put("pose", rawPose);
        }
        sink.accept(data);
    }

    private static Object nullable(Object value) { return value == null ? JSONObject.NULL : value; }

    private void fail(String reason) {
        if (!closing) failure.accept(reason);
        stop();
    }

    synchronized void stop() {
        if (closing) return;
        closing = true;
        handler.post(() -> {
            try {
                if (session != null) {
                    try {
                        if (resumed) session.pause();
                    } finally {
                        session.close();
                    }
                }
            } catch (RuntimeException e) {
                Log.w("VisualOdometry", "Could not release ARCore session cleanly", e);
            } finally {
                if (display != EGL14.EGL_NO_DISPLAY) {
                    EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
                    if (surface != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, surface);
                    if (gl != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, gl);
                    // EGL_DEFAULT_DISPLAY is shared with the navigation WebView.
                }
            }
        });
    }
}
