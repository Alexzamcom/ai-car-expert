package com.aicarexpert.vio;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.os.Debug;
import android.os.PowerManager;
import android.os.Process;
import android.os.SystemClock;

final class Telemetry {
    record Metrics(double fps, double cpu, double pssMiB, int thermal, Double batteryC, Double batteryPct) {}
    private final Context context;
    private final PowerManager power;
    private long previousWall = SystemClock.elapsedRealtime();
    private long previousCpu = Process.getElapsedCpuTime();
    private Metrics current = new Metrics(0, 0, 0, 0, null, null);

    Telemetry(Context context) {
        this.context = context.getApplicationContext();
        power = context.getSystemService(PowerManager.class);
    }

    synchronized Metrics read(double fps) {
        long wall = SystemClock.elapsedRealtime();
        if (wall - previousWall >= 2_000) {
            long cpu = Process.getElapsedCpuTime();
            Debug.MemoryInfo memory = new Debug.MemoryInfo();
            Debug.getMemoryInfo(memory);
            Intent battery = context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            int deciC = battery == null ? Integer.MIN_VALUE :
                    battery.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Integer.MIN_VALUE);
            int level = battery == null ? -1 : battery.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = battery == null ? 0 : battery.getIntExtra(BatteryManager.EXTRA_SCALE, 0);
            current = new Metrics(Double.isFinite(fps) ? fps : current.fps(), 100.0 * (cpu - previousCpu) / (wall - previousWall),
                    memory.getTotalPss() / 1024.0, power.getCurrentThermalStatus(), deciC == Integer.MIN_VALUE ? null : deciC / 10.0,
                    level >= 0 && scale > 0 ? 100.0 * level / scale : null);
            previousCpu = cpu;
            previousWall = wall;
        }
        return current;
    }
}
