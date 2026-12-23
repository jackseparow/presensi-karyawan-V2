const SUPABASE_URL = "https://mnazsfktwborbbjvmpwu.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_bzXyXcyOcJ2jGESFSXF0tg_EDb681iy";
const BUCKET_NAME = "selfie_attendance";
const GPS_ACCURACY_WARN_METERS = 50;
const CROSS_DAY_MAX_HOURS = 18;

const DEFAULT_OFFICE = {
  office_name: "Cakra Sania Sejahtera",
  office_lat: -7.754378876910356,
  office_lng: 110.40573538539907,
  radius_meters: 30,
};

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

let employees = [];
let selectedEmployee = null;
let currentGps = null;
let selfieBlob = null;
let cameraStream = null;
let activeShiftRow = null;

const el = {
  employeeSelect: document.getElementById("employeeSelect"),
  cameraVideo: document.getElementById("cameraVideo"),
  selfiePreview: document.getElementById("selfiePreview"),
  selfieCanvas: document.getElementById("selfieCanvas"),
  captureBtn: document.getElementById("captureBtn"),
  refreshBtn: document.getElementById("refreshBtn"),
  checkGpsBtn: document.getElementById("checkGpsBtn"),
  gpsInfo: document.getElementById("gpsInfo"),
  clockInBtn: document.getElementById("clockInBtn"),
  clockOutBtn: document.getElementById("clockOutBtn"),
  resultMessage: document.getElementById("resultMessage"),
  todaySummary: document.getElementById("todaySummary"),
};

function getLocalDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatTime(iso) {
  if (!iso) return "-";
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime())
    ? "-"
    : dt.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function setBoxStatus(target, text, type = "") {
  if (!target) return;
  target.textContent = text;
  target.className = type ? `info-box ${type}` : "info-box";
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getOfficeConfigForEmployee(emp) {
  const radius = Number(emp?.radius_meters);
  return {
    office_name: emp?.office_name || DEFAULT_OFFICE.office_name,
    office_lat: Number(emp?.office_lat ?? DEFAULT_OFFICE.office_lat),
    office_lng: Number(emp?.office_lng ?? DEFAULT_OFFICE.office_lng),
    radius_meters: Number.isFinite(radius) && radius > 0 ? radius : DEFAULT_OFFICE.radius_meters,
  };
}

function syncCheckGpsButtonLabel(radiusMeters) {
  if (!el.checkGpsBtn) return;
  const r = Number.isFinite(Number(radiusMeters)) && Number(radiusMeters) > 0
    ? Number(radiusMeters)
    : DEFAULT_OFFICE.radius_meters;
  el.checkGpsBtn.textContent = `Cek Lokasi GPS (Radius ${r} m)`;
}

function evaluateGpsAgainstOffice(gpsData, emp) {
  const office = getOfficeConfigForEmployee(emp);
  syncCheckGpsButtonLabel(office.radius_meters);

  const dist = haversineMeters(gpsData.lat, gpsData.lng, office.office_lat, office.office_lng);
  const distanceMeters = Number(dist.toFixed(2));
  const isWithin = dist <= office.radius_meters;
  const radiusStatus = isWithin ? "valid" : "out_of_radius";
  const poorAccuracy = Number(gpsData.accuracy) > GPS_ACCURACY_WARN_METERS;

  currentGps = {
    ...gpsData,
    distance_meters: distanceMeters,
    radius_meters: office.radius_meters,
    is_within_radius: isWithin,
    radius_status: radiusStatus,
  };

  const statusText = isWithin ? "Dalam Radius" : "Di Luar Radius";
  const accNote = poorAccuracy
    ? ` • Akurasi rendah (> ${GPS_ACCURACY_WARN_METERS}m), coba Refresh GPS/Foto.`
    : "";

  setBoxStatus(
    el.gpsInfo,
    `GPS: ${gpsData.lat.toFixed(6)}, ${gpsData.lng.toFixed(6)} (±${Math.round(gpsData.accuracy)}m) • Jarak: ${distanceMeters}m (batas ${office.radius_meters}m) • ${statusText}${accNote}`,
    !isWithin || poorAccuracy ? "warning" : "success"
  );
}

function checkGpsLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      setBoxStatus(el.gpsInfo, "Perangkat tidak mendukung GPS.", "error");
      resolve(null);
      return;
    }

    setBoxStatus(el.gpsInfo, "Mengambil koordinat GPS...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const gpsData = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy || 0,
        };
        evaluateGpsAgainstOffice(gpsData, selectedEmployee);
        resolve(currentGps);
      },
      (err) => {
        setBoxStatus(el.gpsInfo, `Gagal membaca GPS: ${err.message}`, "error");
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  });
}

async function startCamera() {
  try {
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
    }
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user" },
      audio: false,
    });
    el.cameraVideo.srcObject = cameraStream;
    el.cameraVideo.style.display = "block";
    el.selfiePreview.style.display = "none";
  } catch (err) {
    setBoxStatus(el.resultMessage, `Kamera tidak dapat diakses: ${err.message}`, "error");
  }
}

function captureSelfie() {
  if (!el.cameraVideo.srcObject) {
    setBoxStatus(el.resultMessage, "Kamera belum aktif. Klik Refresh GPS/Foto.", "warning");
    return;
  }

  const width = el.cameraVideo.videoWidth || 640;
  const height = el.cameraVideo.videoHeight || 480;
  const canvas = el.selfieCanvas;
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  ctx.drawImage(el.cameraVideo, 0, 0, width, height);

  canvas.toBlob(
    (blob) => {
      if (!blob) {
        setBoxStatus(el.resultMessage, "Gagal mengambil foto selfie.", "error");
        return;
      }
      selfieBlob = blob;
      el.selfiePreview.src = URL.createObjectURL(blob);
      el.selfiePreview.style.display = "block";
      el.cameraVideo.style.display = "none";
      setBoxStatus(el.resultMessage, "Foto selfie siap diunggah.", "success");
    },
    "image/jpeg",
    0.85
  );
}

async function refreshGpsAndCamera() {
  selfieBlob = null;
  currentGps = null;
  await startCamera();
  await checkGpsLocation();
}

async function loadEmployees() {
  const { data, error } = await supabaseClient
    .from("employees")
    .select("*")
    .eq("is_active", true)
    .order("employee_code", { ascending: true });

  if (error) {
    el.employeeSelect.innerHTML = `<option value="">Gagal memuat karyawan</option>`;
    setBoxStatus(el.resultMessage, `Error karyawan: ${error.message}`, "error");
    return;
  }

  employees = data || [];
  el.employeeSelect.innerHTML = `<option value="">-- Pilih Nama Karyawan --</option>`;
  for (const emp of employees) {
    const opt = document.createElement("option");
    opt.value = emp.id;
    opt.textContent = `${emp.employee_code ? emp.employee_code + " - " : ""}${emp.full_name}`;
    el.employeeSelect.appendChild(opt);
  }
}

async function loadEmployeeShiftStatus(employeeId) {
  activeShiftRow = null;
  const today = getLocalDateString();

  if (!employeeId) {
    el.todaySummary.innerHTML = `
      <div class="summary-item"><div class="summary-label">Tanggal Shift</div><div class="summary-val">-</div></div>
      <div class="summary-item"><div class="summary-label">Status</div><div class="summary-val">Pilih karyawan</div></div>
      <div class="summary-item"><div class="summary-label">Jam Masuk</div><div class="summary-val">-</div></div>
      <div class="summary-item"><div class="summary-label">Jam Pulang</div><div class="summary-val">-</div></div>
    `;
    return;
  }

  const { data: openShifts } = await supabaseClient
    .from("attendance_logs")
    .select("*")
    .eq("employee_id", employeeId)
    .is("clock_out_at", null)
    .order("clock_in_at", { ascending: false })
    .limit(1);

  let row = openShifts?.[0] || null;
  if (!row) {
    const { data: todayRows } = await supabaseClient
      .from("attendance_logs")
      .select("*")
      .eq("employee_id", employeeId)
      .eq("work_date", today)
      .order("clock_in_at", { ascending: false })
      .limit(1);
    row = todayRows?.[0] || null;
  }

  activeShiftRow = row;
  const shiftDate = row?.shift_date || row?.work_date || today;
  const statusLabel = !row
    ? "Belum Absen"
    : !row.clock_out_at
      ? row.is_cross_day
        ? "Shift Lintas Hari Aktif"
        : "Sedang Bertugas"
      : "Lengkap Pulang";

  el.todaySummary.innerHTML = `
    <div class="summary-item"><div class="summary-label">Tanggal Shift</div><div class="summary-val">${shiftDate}</div></div>
    <div class="summary-item"><div class="summary-label">Status</div><div class="summary-val">${statusLabel}</div></div>
    <div class="summary-item"><div class="summary-label">Jam Masuk</div><div class="summary-val">${formatTime(row?.clock_in_at)}</div></div>
    <div class="summary-item"><div class="summary-label">Jam Pulang</div><div class="summary-val">${formatTime(row?.clock_out_at)}</div></div>
  `;
}

async function uploadSelfie(employeeId, kind) {
  const stamp = Date.now();
  const filePath = `${employeeId}/${getLocalDateString()}_${kind}_${stamp}.jpg`;
  const { error } = await supabaseClient.storage
    .from(BUCKET_NAME)
    .upload(filePath, selfieBlob, { contentType: "image/jpeg", upsert: false });

  if (error) throw error;
  return filePath;
}

async function submitAttendance(kind) {
  if (!selectedEmployee) {
    setBoxStatus(el.resultMessage, "Pilih karyawan terlebih dahulu.", "warning");
    return;
  }
  if (!selfieBlob) {
    setBoxStatus(el.resultMessage, "Ambil foto selfie terlebih dahulu.", "warning");
    return;
  }

  const gps = currentGps || (await checkGpsLocation());
  if (!gps) return;

  if (!gps.is_within_radius) {
    setBoxStatus(
      el.resultMessage,
      `Presensi ditolak: jarak ${gps.distance_meters}m di luar batas radius ${gps.radius_meters}m.`,
      "error"
    );
    return;
  }

  el.clockInBtn.disabled = true;
  el.clockOutBtn.disabled = true;

  try {
    const now = new Date();
    const todayStr = getLocalDateString(now);
    const selfiePath = await uploadSelfie(selectedEmployee.id, kind);

    if (kind === "in") {
      if (activeShiftRow && !activeShiftRow.clock_out_at) {
        throw new Error("Masih ada shift terbuka yang belum presensi pulang.");
      }

      const payload = {
        employee_id: selectedEmployee.id,
        work_date: todayStr,
        shift_date: todayStr,
        is_cross_day: false,
        clock_in_at: now.toISOString(),
        clock_in_lat: gps.lat,
        clock_in_lng: gps.lng,
        clock_in_accuracy: gps.accuracy,
        clock_in_distance_m: gps.distance_meters,
        status_in: gps.radius_status,
        clock_in_selfie_path: selfiePath,
      };

      const { error } = await supabaseClient.from("attendance_logs").insert(payload);
      if (error) throw error;
      setBoxStatus(el.resultMessage, "Presensi kehadiran berhasil disimpan.", "success");
    } else {
      const targetShift = activeShiftRow && !activeShiftRow.clock_out_at ? activeShiftRow : null;
      if (!targetShift) {
        throw new Error("Belum ada shift aktif untuk presensi pulang.");
      }

      const clockInTime = new Date(targetShift.clock_in_at);
      const elapsedHours = (now.getTime() - clockInTime.getTime()) / (1000 * 60 * 60);
      if (elapsedHours > CROSS_DAY_MAX_HOURS) {
        throw new Error(`Durasi shift melebihi batas ${CROSS_DAY_MAX_HOURS} jam. Hubungi supervisor.`);
      }

      const shiftDate = targetShift.shift_date || targetShift.work_date || todayStr;
      const isCrossDay = shiftDate !== todayStr;

      const updatePayload = {
        shift_date: shiftDate,
        is_cross_day: isCrossDay,
        clock_out_at: now.toISOString(),
        clock_out_lat: gps.lat,
        clock_out_lng: gps.lng,
        clock_out_accuracy: gps.accuracy,
        clock_out_distance_m: gps.distance_meters,
        status_out: gps.radius_status,
        clock_out_selfie_path: selfiePath,
      };

      const { error } = await supabaseClient
        .from("attendance_logs")
        .update(updatePayload)
        .eq("id", targetShift.id);

      if (error) throw error;
      setBoxStatus(
        el.resultMessage,
        isCrossDay
          ? "Presensi pulang lintas hari berhasil disimpan."
          : "Presensi pulang berhasil disimpan.",
        "success"
      );
    }

    selfieBlob = null;
    await loadEmployeeShiftStatus(selectedEmployee.id);
    await startCamera();
  } catch (err) {
    setBoxStatus(el.resultMessage, `Gagal menyimpan presensi: ${err.message}`, "error");
  } finally {
    el.clockInBtn.disabled = false;
    el.clockOutBtn.disabled = false;
  }
}

el.employeeSelect.addEventListener("change", async (e) => {
  const id = e.target.value;
  selectedEmployee = employees.find((item) => String(item.id) === String(id)) || null;
  const office = getOfficeConfigForEmployee(selectedEmployee);
  syncCheckGpsButtonLabel(office.radius_meters);
  if (currentGps) {
    evaluateGpsAgainstOffice(currentGps, selectedEmployee);
  }
  await loadEmployeeShiftStatus(selectedEmployee?.id || "");
});

el.captureBtn.addEventListener("click", captureSelfie);
el.refreshBtn.addEventListener("click", refreshGpsAndCamera);
el.checkGpsBtn.addEventListener("click", checkGpsLocation);
el.clockInBtn.addEventListener("click", () => submitAttendance("in"));
el.clockOutBtn.addEventListener("click", () => submitAttendance("out"));

document.addEventListener("DOMContentLoaded", async () => {
  syncCheckGpsButtonLabel(DEFAULT_OFFICE.radius_meters);
  await loadEmployees();
  await startCamera();
  await checkGpsLocation();
});
