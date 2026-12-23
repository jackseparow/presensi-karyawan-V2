const SUPABASE_URL = "https://mnazsfktwborbbjvmpwu.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_bzXyXcyOcJ2jGESFSXF0tg_EDb681iy";
const BUCKET_NAME = "selfie_attendance";
const LAST_EMP_STORAGE_KEY = "presensi_last_employee_id_v1";
const GPS_ACCURACY_WARN_METERS = 50;
const OPEN_SHIFT_MAX_HOURS = 16;
const OUT_OF_ZONE_MESSAGE =
  "Anda di luar zona kerja, Anda tidak bisa melakukan presensi. Untuk bisa presensi, Anda harus berada di zona kerja";

const DEFAULT_OFFICE = {
  office_name: "Cakra Sania Sejahtera",
  office_lat: -7.754378876910356,
  office_lng: 110.40573538539907,
  radius_meters: 10,
};

let supabaseClient = null;
let employeesMap = new Map();
let currentGps = null;
let compressedSelfieBlob = null;
let compressedSelfiePreviewUrl = null;
let todayAttendanceRow = null;
let isOpenShiftFromYesterday = false;
let cameraStream = null;
let listenersAttached = false;
let isSubmitting = false;
let isRefreshing = false;

function resolveElement(ids) {
  for (const id of ids) {
    const found = document.getElementById(id);
    if (found) return found;
  }
  return null;
}

const el = {
  employeeSelect: null,
  employeeInfo: null,
  todayStatusBox: null,
  btnCheckGps: null,
  btnRefresh: null,
  gpsStatusBox: null,
  btnOpenCamera: null,
  btnCapturePhoto: null,
  btnCloseCamera: null,
  cameraVideo: null,
  cameraCanvas: null,
  selfiePreview: null,
  selfieMeta: null,
  btnClockIn: null,
  btnClockOut: null,
  globalStatus: null,
};

function bindElements() {
  el.employeeSelect = resolveElement(["employeeSelect", "employee_select", "karyawanSelect"]);
  el.employeeInfo = resolveElement(["employeeInfo", "employee_info", "karyawanInfo"]);
  el.todayStatusBox = resolveElement(["todaySummary", "todayStatusBox", "today_status", "statusHariIni"]);
  el.btnCheckGps = resolveElement(["checkGpsBtn", "btnCheckGps", "btnGps", "cekGpsBtn"]);
  el.btnRefresh = resolveElement(["refreshBtn", "btnRefresh", "btnResetGpsFoto"]);
  el.gpsStatusBox = resolveElement(["gpsInfo", "gpsStatusBox", "gps_status", "gpsStatus", "statusGps"]);
  el.btnOpenCamera = resolveElement(["btnOpenCamera", "openCameraBtn"]);
  el.btnCapturePhoto = resolveElement(["btnCapturePhoto", "capturePhotoBtn"]);
  el.btnCloseCamera = resolveElement(["btnCloseCamera", "closeCameraBtn"]);
  el.cameraVideo = resolveElement(["cameraVideo", "videoCamera"]);
  el.cameraCanvas = resolveElement(["cameraCanvas", "canvasCamera"]);
  el.selfiePreview = resolveElement(["selfiePreview", "selfie_preview", "previewFoto"]);
  el.selfieMeta = resolveElement(["selfieMeta", "selfie_meta", "fotoMeta"]);
  el.btnClockIn = resolveElement(["btnClockIn", "clockInBtn", "btnMasuk", "absenMasukBtn"]);
  el.btnClockOut = resolveElement(["btnClockOut", "clockOutBtn", "btnPulang", "absenPulangBtn"]);
  el.globalStatus = resolveElement(["resultMessage", "globalStatus", "global_status", "statusBox", "statusMessage"]);
}

function setBoxStatus(box, message, type = "info") {
  if (!box) return;
  box.textContent = message;
  box.dataset.statusType = type;
}

function setGlobalStatus(message, type = "info") {
  bindElements();
  setBoxStatus(el.globalStatus, message, type);
}

function setTodayStatus(message, type = "info") {
  bindElements();
  setBoxStatus(el.todayStatusBox, message, type);
}

function setGpsStatus(message, type = "info") {
  bindElements();
  if (!el.gpsStatusBox) {
    setGlobalStatus(message, type);
    return;
  }
  setBoxStatus(el.gpsStatusBox, message, type);
}

function getOffsetDateString(daysOffset = 0) {
  const now = new Date();
  now.setDate(now.getDate() + daysOffset);
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getTodayDateString() {
  return getOffsetDateString(0);
}

function formatTimeIndonesian(isoOrDateString) {
  if (!isoOrDateString) return "-";
  const dateObj = new Date(isoOrDateString);
  if (Number.isNaN(dateObj.getTime())) return String(isoOrDateString);
  return dateObj.toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function getSelectedEmployee() {
  bindElements();
  const empId = el.employeeSelect?.value;
  if (!empId) return null;
  return employeesMap.get(String(empId)) || null;
}

function getOfficeConfigForEmployee(emp) {
  return {
    office_name: emp?.office_name || DEFAULT_OFFICE.office_name,
    office_lat: emp?.office_lat !== null && emp?.office_lat !== undefined ? Number(emp.office_lat) : DEFAULT_OFFICE.office_lat,
    office_lng: emp?.office_lng !== null && emp?.office_lng !== undefined ? Number(emp.office_lng) : DEFAULT_OFFICE.office_lng,
    radius_meters: emp?.radius_meters !== null && emp?.radius_meters !== undefined ? Number(emp.radius_meters) : DEFAULT_OFFICE.radius_meters,
  };
}

function isWithinOfficeRadius(gpsData = currentGps, emp = getSelectedEmployee()) {
  if (!gpsData) return false;
  const office = getOfficeConfigForEmployee(emp);
  return Number(gpsData.distance_meters) <= office.radius_meters && gpsData.radius_status === "valid";
}

function getNextAttendanceAction() {
  const alreadyClockedIn = Boolean(todayAttendanceRow?.clock_in_at);
  const alreadyClockedOut = Boolean(todayAttendanceRow?.clock_out_at);
  if (!alreadyClockedIn) return "clock_in";
  if (!alreadyClockedOut) return "clock_out";
  return "completed";
}

function updateActionButtons() {
  bindElements();
  const emp = getSelectedEmployee();
  const hasEmp = Boolean(emp);
  const hasGps = Boolean(currentGps);
  const inZone = hasGps && isWithinOfficeRadius(currentGps, emp);
  const hasSelfie = Boolean(compressedSelfieBlob);
  const nextAction = getNextAttendanceAction();
  const locked = isSubmitting || isRefreshing;

  if (el.btnClockIn) {
    el.btnClockIn.disabled = locked || !(hasEmp && hasGps && inZone && hasSelfie && nextAction === "clock_in");
    el.btnClockIn.textContent = nextAction === "clock_in" ? "Presensi Kehadiran" : "Sudah Hadir";
  }
  if (el.btnClockOut) {
    el.btnClockOut.disabled = locked || !(hasEmp && hasGps && inZone && hasSelfie && nextAction === "clock_out");
    el.btnClockOut.textContent = nextAction === "completed" ? "Sudah Pulang" : "Presensi Pulang";
  }
  if (el.btnCheckGps) el.btnCheckGps.disabled = locked;
  if (el.btnRefresh) el.btnRefresh.disabled = locked;
  if (el.btnOpenCamera) el.btnOpenCamera.disabled = locked;
}

function closeSelfieCamera() {
  bindElements();
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
  }
  if (el.cameraVideo) {
    el.cameraVideo.pause();
    el.cameraVideo.srcObject = null;
    el.cameraVideo.style.display = "none";
  }
  if (el.btnCapturePhoto) el.btnCapturePhoto.disabled = true;
  if (el.btnCloseCamera) el.btnCloseCamera.disabled = true;
}

async function openSelfieCamera() {
  bindElements();
  if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
    setGlobalStatus("Akses kamera membutuhkan koneksi HTTPS yang aman.", "error");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    setGlobalStatus("Browser tidak mendukung akses kamera langsung.", "error");
    return;
  }

  try {
    closeSelfieCamera();
    setGlobalStatus("Meminta izin kamera depan...", "info");
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "user" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });

    if (el.cameraVideo) {
      el.cameraVideo.srcObject = cameraStream;
      el.cameraVideo.style.display = "block";
      await el.cameraVideo.play();
    }
    if (el.btnCapturePhoto) el.btnCapturePhoto.disabled = false;
    if (el.btnCloseCamera) el.btnCloseCamera.disabled = false;
    setGlobalStatus("Kamera aktif. Arahkan wajah lalu tekan Ambil Foto Selfie.", "info");
  } catch (err) {
    const msg =
      err.name === "NotAllowedError"
        ? "Izin kamera ditolak. Aktifkan izin kamera di pengaturan browser."
        : err.name === "NotFoundError"
        ? "Kamera depan tidak ditemukan pada perangkat."
        : `Gagal membuka kamera: ${err.message}`;
    setGlobalStatus(msg, "error");
  }
}

function captureSelfieFromCamera() {
  bindElements();
  if (!cameraStream || !el.cameraVideo || !el.cameraCanvas) {
    setGlobalStatus("Kamera belum aktif.", "warning");
    return;
  }

  const vw = el.cameraVideo.videoWidth || 640;
  const vh = el.cameraVideo.videoHeight || 480;
  const maxWidth = 800;
  const width = vw > maxWidth ? maxWidth : vw;
  const height = Math.round((vh * width) / vw);

  const canvas = el.cameraCanvas;
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext("2d");
  ctx.drawImage(el.cameraVideo, 0, 0, width, height);

  canvas.toBlob(
    (blob) => {
      if (!blob) {
        setGlobalStatus("Gagal mengambil foto selfie dari kamera.", "error");
        return;
      }
      compressedSelfieBlob = blob;
      if (compressedSelfiePreviewUrl) URL.revokeObjectURL(compressedSelfiePreviewUrl);
      compressedSelfiePreviewUrl = URL.createObjectURL(blob);

      if (el.selfiePreview) {
        el.selfiePreview.src = compressedSelfiePreviewUrl;
        el.selfiePreview.style.display = "block";
        el.selfiePreview.style.transform = "scaleX(-1)";
      }
      if (el.selfieMeta) {
        setBoxStatus(el.selfieMeta, `Foto selfie tersimpan (${(blob.size / 1024).toFixed(1)} KB, JPEG).`, "success");
      }
      closeSelfieCamera();
      updateActionButtons();
      setGlobalStatus("Foto selfie berhasil diambil. Siap presensi.", "success");
    },
    "image/jpeg",
    0.72
  );
}

function resetSelfieState() {
  bindElements();
  closeSelfieCamera();
  compressedSelfieBlob = null;
  if (el.selfieMeta) {
    el.selfieMeta.textContent = "";
    delete el.selfieMeta.dataset.statusType;
  }
  if (el.selfiePreview) {
    el.selfiePreview.removeAttribute("src");
    el.selfiePreview.style.display = "none";
  }
  if (compressedSelfiePreviewUrl) {
    URL.revokeObjectURL(compressedSelfiePreviewUrl);
    compressedSelfiePreviewUrl = null;
  }
}

function resetGpsState(message = "Lokasi belum dicek.") {
  currentGps = null;
  setGpsStatus(message, "info");
}

async function loadEmployees(preserveSelection = true) {
  if (!supabaseClient) return;
  bindElements();
  const previousId = preserveSelection ? el.employeeSelect?.value || localStorage.getItem(LAST_EMP_STORAGE_KEY) : "";
  setGlobalStatus("Memuat daftar karyawan...", "info");

  try {
    const { data, error } = await supabaseClient
      .from("employees")
      .select("id, employee_code, full_name, office_name, office_lat, office_lng, radius_meters")
      .eq("is_active", true)
      .order("employee_code", { ascending: true });

    if (error) throw error;

    employeesMap.clear();
    if (el.employeeSelect) {
      el.employeeSelect.innerHTML = `<option value="">-- Pilih Nama Karyawan --</option>`;
      for (const emp of data || []) {
        const key = String(emp.id);
        employeesMap.set(key, emp);
        const opt = document.createElement("option");
        opt.value = key;
        opt.textContent = `${emp.employee_code ? emp.employee_code + " - " : ""}${emp.full_name}`;
        el.employeeSelect.appendChild(opt);
      }
      if (previousId && employeesMap.has(String(previousId))) {
        el.employeeSelect.value = String(previousId);
      }
    }

    await onEmployeeChange();
    setGlobalStatus(`Berhasil memuat ${employeesMap.size} karyawan aktif.`, "success");
  } catch (err) {
    console.error("loadEmployees error:", err);
    setGlobalStatus(`Gagal memuat karyawan: ${err.message}`, "error");
  }
}

async function onEmployeeChange() {
  bindElements();
  const emp = getSelectedEmployee();
  todayAttendanceRow = null;
  isOpenShiftFromYesterday = false;

  if (!emp) {
    if (el.employeeInfo) el.employeeInfo.textContent = "";
    setTodayStatus("Pilih nama karyawan untuk melihat status presensi hari ini.", "info");
    updateActionButtons();
    return;
  }

  localStorage.setItem(LAST_EMP_STORAGE_KEY, String(emp.id));
  const office = getOfficeConfigForEmployee(emp);
  if (el.employeeInfo) {
    el.employeeInfo.textContent = `${emp.full_name} (${emp.employee_code || "-"}) • ${office.office_name} • Radius: ${office.radius_meters}m`;
  }

  if (currentGps) evaluateGpsAgainstOffice(currentGps, emp);
  await loadTodayAttendance(emp);
  updateActionButtons();
}

async function loadTodayAttendance(emp) {
  if (!supabaseClient) return;
  const todayStr = getTodayDateString();
  const yesterdayStr = getOffsetDateString(-1);
  setTodayStatus(`Memeriksa status presensi tanggal ${todayStr}...`, "info");

  try {
    const { data: todayRow, error: todayErr } = await supabaseClient
      .from("attendance_logs")
      .select("*")
      .eq("employee_id", emp.id)
      .eq("work_date", todayStr)
      .maybeSingle();

    if (todayErr) throw todayErr;

    let activeRow = todayRow || null;
    let openFromYesterday = false;

    if (!activeRow) {
      const { data: prevRows, error: prevErr } = await supabaseClient
        .from("attendance_logs")
        .select("*")
        .eq("employee_id", emp.id)
        .eq("work_date", yesterdayStr)
        .not("clock_in_at", "is", null)
        .is("clock_out_at", null)
        .order("clock_in_at", { ascending: false })
        .limit(1);

      if (prevErr) throw prevErr;

      const candidate = prevRows?.[0] || null;
      if (candidate?.clock_in_at) {
        const elapsedHours = (Date.now() - new Date(candidate.clock_in_at).getTime()) / (1000 * 60 * 60);
        if (elapsedHours >= 0 && elapsedHours <= OPEN_SHIFT_MAX_HOURS) {
          activeRow = candidate;
          openFromYesterday = true;
        }
      }
    }

    todayAttendanceRow = activeRow;
    isOpenShiftFromYesterday = openFromYesterday;

    if (!todayAttendanceRow) {
      setTodayStatus(`Tanggal ${todayStr}: Belum ada Presensi Kehadiran untuk ${emp.full_name}.`, "info");
    } else if (todayAttendanceRow.clock_in_at && !todayAttendanceRow.clock_out_at) {
      const shiftLabel = isOpenShiftFromYesterday
        ? `Shift lintas hari (mulai ${todayAttendanceRow.shift_date || todayAttendanceRow.work_date})`
        : `Tanggal ${todayStr}`;
      setTodayStatus(
        `${shiftLabel}: Sudah hadir pukul ${formatTimeIndonesian(todayAttendanceRow.clock_in_at)} (${todayAttendanceRow.status_in || "-"}). Silakan lakukan Presensi Pulang.`,
        "success"
      );
    } else {
      setTodayStatus(
        `Tanggal ${todayAttendanceRow.shift_date || todayStr}: Lengkap — Hadir ${formatTimeIndonesian(todayAttendanceRow.clock_in_at)} (${todayAttendanceRow.status_in || "-"}) | Pulang ${formatTimeIndonesian(todayAttendanceRow.clock_out_at)} (${todayAttendanceRow.status_out || "-"}).`,
        "success"
      );
    }
  } catch (err) {
    console.error("loadTodayAttendance error:", err);
    setTodayStatus(`Gagal memeriksa status hari ini: ${err.message || JSON.stringify(err)}`, "error");
  }
}

function evaluateGpsAgainstOffice(gpsData, emp) {
  const office = getOfficeConfigForEmployee(emp || getSelectedEmployee());
  const distanceMeters = haversineMeters(gpsData.lat, gpsData.lng, office.office_lat, office.office_lng);
  const isWithin = distanceMeters <= office.radius_meters;
  const poorAccuracy = Number(gpsData.accuracy) > GPS_ACCURACY_WARN_METERS;
  const statusLabel = isWithin ? "valid" : "out_of_radius";
  const statusText = isWithin ? "Dalam Radius" : "Di Luar Radius";

  currentGps = {
    ...gpsData,
    distance_meters: Number(distanceMeters.toFixed(2)),
    radius_status: statusLabel,
  };

  const accNote = poorAccuracy ? ` • Akurasi rendah (> ${GPS_ACCURACY_WARN_METERS}m), coba Refresh GPS/Foto.` : "";
  setGpsStatus(
    `GPS: ${gpsData.lat.toFixed(6)}, ${gpsData.lng.toFixed(6)} (±${Math.round(gpsData.accuracy)}m) • Jarak: ${currentGps.distance_meters}m (batas ${office.radius_meters}m) • ${statusText}${accNote}`,
    !isWithin || poorAccuracy ? "warning" : "success"
  );

  if (!isWithin) {
    setGlobalStatus(OUT_OF_ZONE_MESSAGE, "error");
  }
}

function handleCheckGps() {
  bindElements();
  if (!window.isSecureContext && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") {
    setGpsStatus("Akses GPS membutuhkan koneksi HTTPS yang aman.", "error");
    return;
  }
  if (!("geolocation" in navigator)) {
    setGpsStatus("Browser tidak mendukung Geolocation.", "error");
    return;
  }

  const emp = getSelectedEmployee();
  if (!emp && employeesMap.size > 0) {
    setGpsStatus("Pilih nama karyawan terlebih dahulu sebelum cek GPS.", "warning");
    return;
  }

  setGpsStatus("Meminta izin & mengambil koordinat GPS...", "info");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      evaluateGpsAgainstOffice(
        {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          checked_at: new Date().toISOString(),
        },
        emp
      );
      updateActionButtons();
    },
    (err) => {
      const reason =
        err.code === 1 ? "Izin lokasi ditolak." :
        err.code === 2 ? "Lokasi tidak tersedia." :
        err.code === 3 ? "Waktu tunggu GPS habis. Coba lagi." : err.message;
      setGpsStatus(`Gagal mengambil GPS: ${reason}`, "error");
      updateActionButtons();
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
  );
}

async function handleRefreshGpsAndPhoto() {
  if (isSubmitting || isRefreshing) return;
  isRefreshing = true;
  updateActionButtons();
  try {
    resetGpsState("GPS direset. Mengambil ulang data & status...");
    resetSelfieState();
    await loadEmployees(true);
    setGlobalStatus("GPS dan foto telah di-refresh. Silakan cek GPS dan ambil foto selfie baru.", "info");
  } finally {
    isRefreshing = false;
    updateActionButtons();
  }
}

async function uploadSelfieToStorage(emp, type, anchorDate = getTodayDateString()) {
  const codePart = (emp.employee_code || String(emp.id)).replace(/[^a-zA-Z0-9_-]/g, "_");
  const fileName = type === "in" ? "in.jpg" : "out.jpg";
  const storagePath = `${anchorDate}/${codePart}/${fileName}`;

  const { error: uploadError } = await supabaseClient.storage
    .from(BUCKET_NAME)
    .upload(storagePath, compressedSelfieBlob, { contentType: "image/jpeg", upsert: true });

  if (uploadError) throw new Error(`Upload ke bucket "${BUCKET_NAME}" gagal: ${uploadError.message}`);
  return storagePath;
}

function formatDbError(err, fallbackAction) {
  if (err?.code === "23505") {
    return "Shift terbuka masih berjalan atau presensi untuk tanggal shift ini sudah tercatat.";
  }
  return `Gagal ${fallbackAction}: ${err?.message || JSON.stringify(err)}`;
}

async function handleClockIn() {
  if (isSubmitting) return;
  bindElements();
  const emp = getSelectedEmployee();
  if (!emp || !currentGps || !compressedSelfieBlob) {
    setGlobalStatus("Lengkapi pilihan karyawan, cek GPS, dan ambil foto selfie terlebih dahulu.", "warning");
    return;
  }
  if (!isWithinOfficeRadius(currentGps, emp)) {
    setGlobalStatus(OUT_OF_ZONE_MESSAGE, "error");
    updateActionButtons();
    return;
  }
  if (todayAttendanceRow?.clock_in_at) {
    setGlobalStatus("Presensi kehadiran hari ini sudah tercatat.", "warning");
    return;
  }

  isSubmitting = true;
  updateActionButtons();
  const nowIso = new Date().toISOString();
  const todayStr = getTodayDateString();

  try {
    setGlobalStatus("Mengunggah foto selfie kehadiran...", "info");
    const selfiePath = await uploadSelfieToStorage(emp, "in", todayStr);

    setGlobalStatus("Menyimpan presensi kehadiran...", "info");
    const payload = {
      employee_id: emp.id,
      work_date: todayStr,
      shift_date: todayStr,
      is_cross_day: false,
      clock_in_at: nowIso,
      status_in: currentGps.radius_status,
      clock_in_lat: currentGps.lat,
      clock_in_lng: currentGps.lng,
      clock_in_accuracy: currentGps.accuracy,
      clock_in_distance_m: currentGps.distance_meters,
      clock_in_selfie_path: selfiePath,
    };

    const { data, error } = await supabaseClient.from("attendance_logs").insert(payload).select("*").single();
    if (error) throw error;

    todayAttendanceRow = data;
    isOpenShiftFromYesterday = false;
    resetSelfieState();
    await loadTodayAttendance(emp);
    setGlobalStatus(`Presensi kehadiran berhasil dicatat pukul ${formatTimeIndonesian(nowIso)}.`, "success");
  } catch (err) {
    console.error("handleClockIn error:", err);
    setGlobalStatus(formatDbError(err, "presensi kehadiran"), "error");
  } finally {
    isSubmitting = false;
    updateActionButtons();
  }
}

async function handleClockOut() {
  if (isSubmitting) return;
  bindElements();
  const emp = getSelectedEmployee();
  if (!emp || !currentGps || !compressedSelfieBlob) {
    setGlobalStatus("Lengkapi pilihan karyawan, cek GPS, dan ambil foto selfie terlebih dahulu.", "warning");
    return;
  }
  if (!isWithinOfficeRadius(currentGps, emp)) {
    setGlobalStatus(OUT_OF_ZONE_MESSAGE, "error");
    updateActionButtons();
    return;
  }
  if (!todayAttendanceRow?.id || !todayAttendanceRow?.clock_in_at) {
    setGlobalStatus("Belum ada catatan Presensi Kehadiran untuk shift ini.", "warning");
    return;
  }

  isSubmitting = true;
  updateActionButtons();
  const nowIso = new Date().toISOString();
  const todayStr = getTodayDateString();
  const shiftAnchorDate = todayAttendanceRow.shift_date || todayAttendanceRow.work_date || todayStr;
  const isCrossDay = shiftAnchorDate !== todayStr;

  try {
    setGlobalStatus("Mengunggah foto selfie pulang...", "info");
    const selfiePath = await uploadSelfieToStorage(emp, "out", shiftAnchorDate);

    setGlobalStatus("Menyimpan presensi pulang...", "info");
    const payload = {
      shift_date: shiftAnchorDate,
      is_cross_day: isCrossDay,
      clock_out_at: nowIso,
      status_out: currentGps.radius_status,
      clock_out_lat: currentGps.lat,
      clock_out_lng: currentGps.lng,
      clock_out_accuracy: currentGps.accuracy,
      clock_out_distance_m: currentGps.distance_meters,
      clock_out_selfie_path: selfiePath,
    };

    const { data, error } = await supabaseClient
      .from("attendance_logs")
      .update(payload)
      .eq("id", todayAttendanceRow.id)
      .select("*")
      .single();
    if (error) throw error;

    todayAttendanceRow = data;
    isOpenShiftFromYesterday = false;
    resetSelfieState();
    await loadTodayAttendance(emp);
    setGlobalStatus(`Presensi pulang berhasil dicatat pukul ${formatTimeIndonesian(nowIso)}.`, "success");
  } catch (err) {
    console.error("handleClockOut error:", err);
    setGlobalStatus(formatDbError(err, "presensi pulang"), "error");
  } finally {
    isSubmitting = false;
    updateActionButtons();
  }
}

function attachListeners() {
  bindElements();
  if (listenersAttached) return;
  el.employeeSelect?.addEventListener("change", onEmployeeChange);
  el.btnCheckGps?.addEventListener("click", handleCheckGps);
  el.btnRefresh?.addEventListener("click", handleRefreshGpsAndPhoto);
  el.btnOpenCamera?.addEventListener("click", openSelfieCamera);
  el.btnCapturePhoto?.addEventListener("click", captureSelfieFromCamera);
  el.btnCloseCamera?.addEventListener("click", closeSelfieCamera);
  el.btnClockIn?.addEventListener("click", handleClockIn);
  el.btnClockOut?.addEventListener("click", handleClockOut);
  window.addEventListener("pagehide", closeSelfieCamera);
  listenersAttached = true;
}

function initSupabaseClient() {
  if (!window.supabase || typeof window.supabase.createClient !== "function") {
    setGlobalStatus("SDK Supabase tidak termuat.", "error");
    return false;
  }
  supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  return true;
}

async function initApp() {
  bindElements();
  attachListeners();
  updateActionButtons();
  if (!initSupabaseClient()) return;
  await loadEmployees(true);
}

document.addEventListener("DOMContentLoaded", initApp);
