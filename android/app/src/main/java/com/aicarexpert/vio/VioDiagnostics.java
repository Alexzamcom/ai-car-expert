package com.aicarexpert.vio;

import android.Manifest;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.opengl.GLSurfaceView;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.widget.FrameLayout;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.ar.core.ArCoreApk;
import com.google.ar.core.CameraConfig;
import com.google.ar.core.CameraConfigFilter;
import com.google.ar.core.Config;
import com.google.ar.core.Frame;
import com.google.ar.core.Session;
import com.google.ar.core.TrackingState;
import java.util.Comparator;
import java.util.EnumSet;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "VioDiagnostics", permissions = @Permission(alias = "camera", strings = Manifest.permission.CAMERA))
public final class VioDiagnostics extends Plugin implements CameraView.Host, SensorEventListener {
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile Session running;
    private volatile long lastFrame;
    private GLSurfaceView surface;
    private SensorManager sensors;
    private volatile JSObject accelerometer, gyroscope;
    private Odometry odometry;
    private Telemetry telemetry;
    private long lastMessage;
    private boolean trip, requestedInstall;
    private String tripId;

    @PluginMethod public void prepare(PluginCall call) {
        if (Build.VERSION.SDK_INT < 29) {
            call.reject("Потрібен Android 10 або новіший");
        } else if (getPermissionState("camera") != PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraPermission");
        } else {
            getActivity().runOnUiThread(() -> prepareAr(call));
        }
    }

    @PermissionCallback private void cameraPermission(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) call.reject("Камера недоступна");
        else getActivity().runOnUiThread(() -> prepareAr(call));
    }

    private void prepareAr(PluginCall call) {
        try {
            var result = ArCoreApk.getInstance().requestInstall(getActivity(), !requestedInstall);
            requestedInstall = result == ArCoreApk.InstallStatus.INSTALL_REQUESTED;
            JSObject status = new JSObject();
            status.put("ready", !requestedInstall);
            call.resolve(status);
        } catch (Exception error) {
            requestedInstall = false;
            call.reject("ARCore: " + error.getClass().getSimpleName());
        }
    }

    @PluginMethod public void start(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            stopTrip();
            String id = call.getString("tripId");
            if (Build.VERSION.SDK_INT < 29 || id == null) { call.reject("VIO недоступна"); return; }
            tripId = id;
            trip = true;
            odometry = new Odometry();
            telemetry = new Telemetry(getContext());
            lastMessage = 0;
            sensors = getContext().getSystemService(SensorManager.class);
            watch(Sensor.TYPE_ACCELEROMETER);
            watch(Sensor.TYPE_GYROSCOPE);
            String problem = null;
            Session session = null;
            try {
                if (getPermissionState("camera") != PermissionState.GRANTED ||
                        ArCoreApk.getInstance().checkAvailability(getContext()) != ArCoreApk.Availability.SUPPORTED_INSTALLED) {
                    problem = "camera_or_arcore_unavailable";
                } else {
                    session = new Session(getContext());
                    var filter = new CameraConfigFilter(session)
                            .setFacingDirection(CameraConfig.FacingDirection.BACK)
                            .setTargetFps(EnumSet.of(CameraConfig.TargetFps.TARGET_FPS_30))
                            .setDepthSensorUsage(EnumSet.of(CameraConfig.DepthSensorUsage.DO_NOT_USE));
                    Session configured = session;
                    session.getSupportedCameraConfigs(filter).stream()
                            .min(Comparator.comparingLong(c -> (long)c.getTextureSize().getWidth() * c.getTextureSize().getHeight()))
                            .ifPresent(configured::setCameraConfig);
                    var config = new Config(session);
                    config.setPlaneFindingMode(Config.PlaneFindingMode.DISABLED);
                    config.setLightEstimationMode(Config.LightEstimationMode.DISABLED);
                    config.setDepthMode(Config.DepthMode.DISABLED);
                    config.setUpdateMode(Config.UpdateMode.BLOCKING);
                    session.configure(config);
                    session.resume();
                    running = session;
                    surface = new GLSurfaceView(getActivity());
                    surface.setEGLContextClientVersion(2);
                    surface.setRenderer(new CameraView(this));
                    FrameLayout root = getActivity().findViewById(android.R.id.content);
                    root.addView(surface, 0, new FrameLayout.LayoutParams(8, 8, Gravity.BOTTOM | Gravity.END));
                    lastFrame = SystemClock.elapsedRealtime();
                }
            } catch (Exception error) {
                if (session != null && session != running) session.close();
                closeCamera();
                problem = error.getClass().getSimpleName();
            }
            JSObject status = new JSObject();
            status.put("camera", running != null);
            status.put("reason", problem);
            main.postDelayed(watchdog, 1000);
            call.resolve(status);
        });
    }

    @PluginMethod public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> { stopTrip(); call.resolve(); });
    }

    @Override protected void handleOnPause() {
        stopTrip();
        notifyListeners("paused", new JSObject());
    }

    @Override protected void handleOnDestroy() { stopTrip(); }

    private void watch(int type) {
        if (sensors == null) return;
        Sensor sensor = sensors.getDefaultSensor(type);
        if (sensor != null) sensors.registerListener(this, sensor, 100_000);
    }

    @Override public void onSensorChanged(SensorEvent event) {
        if (event.values.length < 3) return;
        JSObject reading = new JSObject();
        reading.put("ns", event.timestamp);
        reading.put("xyz", new JSONArray().put((Object)event.values[0]).put((Object)event.values[1]).put((Object)event.values[2]));
        if (event.sensor.getType() == Sensor.TYPE_ACCELEROMETER) accelerometer = reading;
        else gyroscope = reading;
    }

    @Override public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            if (!trip) return;
            var metrics = telemetry.read(Double.NaN);
            if (running != null && metrics.thermal() >= 3) {
                closeCamera();
                publish(odometry.unavailable(SystemClock.elapsedRealtimeNanos(), "thermal_limit"), null, metrics);
            } else if (running == null || SystemClock.elapsedRealtime() - lastFrame > 1200) {
                synchronized (VioDiagnostics.this) {
                    publish(odometry.unavailable(SystemClock.elapsedRealtimeNanos(),
                            running == null ? "camera_off" : "camera_stalled"), null, metrics);
                }
            }
            main.postDelayed(this, 1000);
        }
    };

    @Override public synchronized void frame(Frame frame, double fps) {
        if (running == null) return;
        lastFrame = SystemClock.elapsedRealtime();
        var camera = frame.getCamera();
        long timestamp = frame.getTimestamp();
        Odometry.Pose pose = null;
        Odometry.Sample sample;
        if (camera.getTrackingState() != TrackingState.TRACKING) {
            sample = odometry.unavailable(timestamp, camera.getTrackingFailureReason().name());
        } else {
            var p = camera.getPose();
            float[] axis = p.getZAxis();
            double yaw = Math.hypot(axis[0], axis[2]) >= .45
                    ? Math.toDegrees(Math.atan2(-axis[0], axis[2])) : Double.NaN;
            pose = new Odometry.Pose(timestamp, p.tx(), p.ty(), p.tz(), yaw);
            sample = odometry.update(pose);
        }
        if (sample == null || (sample.speedMps() == null && timestamp - lastMessage < 450_000_000L)) return;
        lastMessage = timestamp;
        publish(sample, pose, telemetry.read(fps));
    }

    private void publish(Odometry.Sample s, Odometry.Pose pose, Telemetry.Metrics m) {
        JSObject sample = new JSObject();
        sample.put("tripId", tripId);
        sample.put("at", System.currentTimeMillis());
        sample.put("ns", s.ns());
        sample.put("coveredM", s.coveredM());
        sample.put("speedMps", value(s.speedMps()));
        sample.put("stopped", value(s.stopped()));
        sample.put("headingDeg", value(s.headingDeg()));
        sample.put("turnDeg", value(s.turnDeg()));
        sample.put("quality", s.quality());
        sample.put("gaps", s.gaps());
        sample.put("reason", s.reason());
        sample.put("fps", m.fps());
        sample.put("cpu", m.cpu());
        sample.put("pssMiB", m.pssMiB());
        sample.put("thermal", m.thermal());
        sample.put("batteryC", value(m.batteryC()));
        sample.put("batteryPct", value(m.batteryPct()));
        if (pose != null && Double.isFinite(pose.yaw())) {
            sample.put("pose", new JSONArray().put((Object)pose.x()).put((Object)pose.y()).put((Object)pose.z()).put((Object)pose.yaw()));
        }
        sample.put("accelerometer", value(accelerometer));
        sample.put("gyroscope", value(gyroscope));
        notifyListeners("sample", sample);
    }

    private static Object value(Object value) { return value == null ? JSONObject.NULL : value; }

    @Override public Session session() { return running; }
    @Override public int rotation() { return getActivity().getWindowManager().getDefaultDisplay().getRotation(); }

    @Override public void failure(String message) {
        main.post(() -> {
            if (!trip) return;
            closeCamera();
            publish(odometry.unavailable(SystemClock.elapsedRealtimeNanos(), message), null, telemetry.read(0));
        });
    }

    private void closeCamera() {
        Session session = running;
        running = null;
        if (surface != null) {
            surface.onPause();
            if (surface.getParent() instanceof FrameLayout parent) parent.removeView(surface);
            surface = null;
        }
        if (session != null) {
            session.pause();
            session.close();
        }
    }

    private void stopTrip() {
        trip = false;
        main.removeCallbacks(watchdog);
        closeCamera();
        if (sensors != null) sensors.unregisterListener(this);
        accelerometer = gyroscope = null;
    }
}
