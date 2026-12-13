(() => {
  "use strict";

  const MAX_EDGE = 1920;
  const MAX_PIXELS = 2600000;
  const MAX_CLEANUP_PIXELS = 120000;
  const MAX_FILL_ROUNDS = 120;
  const MAX_CLEANUP_REGION = 520000;

  const el = (id) => document.getElementById(id);
  const photoCanvas = el("photoCanvas");
  const maskCanvas = el("maskCanvas");
  const photoCtx = photoCanvas.getContext("2d");
  const maskCtx = maskCanvas.getContext("2d", { willReadFrequently: true });

  const state = {
    base: null,
    original: null,
    preview: null,
    tool: "cleanup",
    brush: 26,
    painting: false,
    lastPoint: null,
    expandFactor: 1.24,
    expandMode: "mirror",
    reframeX: 0,
    reframeY: 0,
    reframePerspective: 42,
    undoStack: [],
    redoStack: [],
    busy: false,
    fileName: "photo",
    zoom: 1,
    panX: 0,
    panY: 0,
    previewToken: 0,
    isPanning: false,
    panPointerId: null,
    panLastX: 0,
    panLastY: 0,
    isPinching: false,
    isComparing: false
  };

  const gesturePointers = new Map();
  let pinchStartDistance = 0;
  let pinchStartZoom = 1;
  let pinchStartPanX = 0;
  let pinchStartPanY = 0;
  let pinchStartCenterX = 0;
  let pinchStartCenterY = 0;

  function setStatus(message) {
    el("statusLine").textContent = message;
  }

  function showBusy(message) {
    state.busy = true;
    el("busyText").textContent = message || "画像を処理しています";
    el("busyLayer").hidden = false;
    document.querySelectorAll("button").forEach((button) => {
      if (button.id !== "helpButton") button.disabled = true;
    });
  }

  function hideBusy() {
    state.busy = false;
    el("busyLayer").hidden = true;
    updateButtons();
  }

  function updateButtons() {
    const hasImage = !!state.base;
    el("chooseButton").disabled = state.busy;
    el("undoButton").disabled = !hasImage || state.undoStack.length === 0 || state.busy;
    el("redoButton").disabled = !hasImage || state.redoStack.length === 0 || state.busy;
    el("resetButton").disabled = !hasImage || state.busy;
    el("exportButton").disabled = !hasImage || state.busy;
    el("applyReframeButton").disabled = !hasImage || !state.preview || state.busy;
    ["zoomOutButton", "zoomInButton", "zoomFitButton"].forEach((id) => {
      el(id).disabled = !hasImage || state.busy;
    });
    el("zoomOutButton").disabled = !hasImage || state.busy || state.zoom <= 1;
    el("zoomInButton").disabled = !hasImage || state.busy || state.zoom >= 3;
    el("zoomFitButton").textContent = Math.round(state.zoom * 100) + "%";
    document.querySelectorAll(".tool-button").forEach((button) => {
      button.disabled = !hasImage || state.busy;
    });
    document.querySelectorAll(".tool-controls button, .tool-controls input").forEach((node) => {
      node.disabled = !hasImage || state.busy;
    });
  }

  function makeCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  function cloneCanvas(source) {
    const copy = makeCanvas(source.width, source.height);
    const context = copy.getContext("2d");
    context.drawImage(source, 0, 0);
    return copy;
  }

  function copyImageData(imageData) {
    const copy = new ImageData(imageData.width, imageData.height);
    copy.data.set(imageData.data);
    return copy;
  }

  function snapshotCurrent() {
    if (!state.base) return null;
    const context = state.base.getContext("2d", { willReadFrequently: true });
    return {
      width: state.base.width,
      height: state.base.height,
      imageData: context.getImageData(0, 0, state.base.width, state.base.height)
    };
  }

  function pushUndo() {
    const snapshot = snapshotCurrent();
    if (!snapshot) return;
    state.undoStack.push(snapshot);
    if (state.undoStack.length > 3) state.undoStack.shift();
    state.redoStack = [];
    updateButtons();
  }

  function restoreSnapshot(snapshot) {
    if (!snapshot) return;
    const canvas = makeCanvas(snapshot.width, snapshot.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.putImageData(snapshot.imageData, 0, 0);
    state.base = canvas;
    state.preview = null;
    clearMask();
    configureCanvases();
    updateButtons();
  }

  function undo() {
    if (!state.base || state.undoStack.length === 0 || state.busy) return;
    state.redoStack.push(snapshotCurrent());
    restoreSnapshot(state.undoStack.pop());
    setStatus("1つ前の編集に戻しました");
  }

  function redo() {
    if (!state.base || state.redoStack.length === 0 || state.busy) return;
    state.undoStack.push(snapshotCurrent());
    if (state.undoStack.length > 3) state.undoStack.shift();
    restoreSnapshot(state.redoStack.pop());
    setStatus("編集をやり直しました");
  }

  function configureCanvases() {
    if (!state.base) return;
    const width = state.base.width;
    const height = state.base.height;
    photoCanvas.width = width;
    photoCanvas.height = height;
    maskCanvas.width = width;
    maskCanvas.height = height;
    updateCanvasLayout();
    drawStage();
  }

  function updateCanvasLayout() {
    if (!state.base || el("canvasWrap").hidden) return;
    const stage = el("stage");
    const availableWidth = Math.max(1, stage.clientWidth - 28);
    const availableHeight = Math.max(1, stage.clientHeight - 28);
    const scale = Math.min(availableWidth / state.base.width, availableHeight / state.base.height);
    const cssWidth = Math.max(1, Math.floor(state.base.width * scale));
    const cssHeight = Math.max(1, Math.floor(state.base.height * scale));
    [photoCanvas, maskCanvas].forEach((item) => {
      item.style.width = cssWidth + "px";
      item.style.height = cssHeight + "px";
      item.style.transform =
        "translate(calc(-50% + " + state.panX + "px), calc(-50% + " + state.panY + "px)) scale(" + state.zoom + ")";
    });
    stage.classList.toggle("is-zoomed", state.zoom > 1.01);
    updateButtons();
  }

  function drawStage() {
    if (!state.base) return;
    const source = state.preview || state.base;
    if (photoCanvas.width !== source.width || photoCanvas.height !== source.height) {
      photoCanvas.width = source.width;
      photoCanvas.height = source.height;
    }
    photoCtx.clearRect(0, 0, photoCanvas.width, photoCanvas.height);
    photoCtx.drawImage(source, 0, 0);
    updateCanvasLayout();
  }

  function clearMask() {
    if (!state.base) return;
    maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
  }

  function gesturePointerDown(event) {
    if (event.pointerType !== "touch" || !state.base || state.busy) return;
    if (event.target.closest && event.target.closest(".zoom-control, .canvas-caption")) return;
    gesturePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (gesturePointers.size === 2) {
      const points = Array.from(gesturePointers.values());
      pinchStartDistance = Math.max(1, Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y));
      pinchStartCenterX = (points[0].x + points[1].x) / 2;
      pinchStartCenterY = (points[0].y + points[1].y) / 2;
      pinchStartZoom = state.zoom;
      pinchStartPanX = state.panX;
      pinchStartPanY = state.panY;
      state.isPinching = true;
      state.isPanning = false;
      state.painting = false;
      state.lastPoint = null;
      el("stage").classList.add("is-panning");
      event.preventDefault();
    }
  }

  function gesturePointerMove(event) {
    if (!gesturePointers.has(event.pointerId)) return;
    gesturePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!state.isPinching || gesturePointers.size < 2) return;
    const points = Array.from(gesturePointers.values());
    const distance = Math.max(1, Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y));
    const centerX = (points[0].x + points[1].x) / 2;
    const centerY = (points[0].y + points[1].y) / 2;
    state.zoom = Math.max(1, Math.min(3, pinchStartZoom * distance / pinchStartDistance));
    const stage = el("stage");
    const fitWidth = Math.max(1, parseFloat(photoCanvas.style.width) || photoCanvas.getBoundingClientRect().width / state.zoom);
    const fitHeight = Math.max(1, parseFloat(photoCanvas.style.height) || photoCanvas.getBoundingClientRect().height / state.zoom);
    const maxX = Math.max(0, (fitWidth * state.zoom - stage.clientWidth) / 2 + 20);
    const maxY = Math.max(0, (fitHeight * state.zoom - stage.clientHeight) / 2 + 20);
    state.panX = Math.max(-maxX, Math.min(maxX, pinchStartPanX + centerX - pinchStartCenterX));
    state.panY = Math.max(-maxY, Math.min(maxY, pinchStartPanY + centerY - pinchStartCenterY));
    if (state.zoom <= 1.01) {
      state.zoom = 1;
      state.panX = 0;
      state.panY = 0;
    }
    const transform = "translate(calc(-50% + " + state.panX + "px), calc(-50% + " + state.panY + "px)) scale(" + state.zoom + ")";
    photoCanvas.style.transform = transform;
    maskCanvas.style.transform = transform;
    stage.classList.toggle("is-zoomed", state.zoom > 1.01);
    el("zoomFitButton").textContent = Math.round(state.zoom * 100) + "%";
    updateButtons();
    event.preventDefault();
  }

  function gesturePointerEnd(event) {
    if (!gesturePointers.has(event.pointerId)) return;
    gesturePointers.delete(event.pointerId);
    if (gesturePointers.size < 2) {
      state.isPinching = false;
      if (state.zoom <= 1.01) {
        state.zoom = 1;
        state.panX = 0;
        state.panY = 0;
        updateCanvasLayout();
      }
      el("stage").classList.remove("is-panning");
    }
  }

  function showOriginalComparison() {
    if (!state.base || !state.original || state.busy || state.isComparing) return;
    state.isComparing = true;
    const width = photoCanvas.width;
    const height = photoCanvas.height;
    photoCtx.save();
    photoCtx.fillStyle = "#08090c";
    photoCtx.fillRect(0, 0, width, height);
    const scale = Math.min(width / state.original.width, height / state.original.height);
    const drawWidth = state.original.width * scale;
    const drawHeight = state.original.height * scale;
    photoCtx.drawImage(
      state.original,
      (width - drawWidth) / 2,
      (height - drawHeight) / 2,
      drawWidth,
      drawHeight
    );
    photoCtx.restore();
    el("compareButton").classList.add("pressed");
    el("compareButton").textContent = "オリジナル";
  }

  function hideOriginalComparison() {
    if (!state.isComparing) return;
    state.isComparing = false;
    el("compareButton").classList.remove("pressed");
    el("compareButton").textContent = "比較";
    drawStage();
  }

  function setZoom(value) {
    if (!state.base || state.busy) return;
    state.zoom = Math.max(1, Math.min(3, Math.round(value * 4) / 4));
    if (state.zoom <= 1) {
      state.panX = 0;
      state.panY = 0;
    }
    updateCanvasLayout();
    updateButtons();
  }

  function beginPan(event) {
    if (!state.base || state.busy || state.isPinching || state.tool === "cleanup" || state.zoom <= 1.01) return;
    if (event.target.closest && event.target.closest(".zoom-control")) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    state.isPanning = true;
    state.panPointerId = event.pointerId;
    state.panLastX = event.clientX;
    state.panLastY = event.clientY;
    try { el("stage").setPointerCapture(event.pointerId); } catch (error) { /* Optional pointer capture. */ }
    el("stage").classList.add("is-panning");
    event.preventDefault();
  }

  function movePan(event) {
    if (!state.isPanning || event.pointerId !== state.panPointerId) return;
    const deltaX = event.clientX - state.panLastX;
    const deltaY = event.clientY - state.panLastY;
    state.panLastX = event.clientX;
    state.panLastY = event.clientY;
    state.panX += deltaX;
    state.panY += deltaY;

    const stage = el("stage");
    const rect = photoCanvas.getBoundingClientRect();
    const maxX = Math.max(0, (rect.width - stage.clientWidth) / 2 + 20);
    const maxY = Math.max(0, (rect.height - stage.clientHeight) / 2 + 20);
    state.panX = Math.max(-maxX, Math.min(maxX, state.panX));
    state.panY = Math.max(-maxY, Math.min(maxY, state.panY));
    const transform = "translate(calc(-50% + " + state.panX + "px), calc(-50% + " + state.panY + "px)) scale(" + state.zoom + ")";
    photoCanvas.style.transform = transform;
    maskCanvas.style.transform = transform;
    event.preventDefault();
  }

  function endPan(event) {
    if (!state.isPanning || (event && event.pointerId !== state.panPointerId)) return;
    state.isPanning = false;
    state.panPointerId = null;
    el("stage").classList.remove("is-panning");
  }

  function setTool(tool) {
    if (!state.base || state.busy) return;
    state.tool = tool;
    state.preview = null;
    state.previewToken += 1;
    clearMask();
    const panel = el("toolPanel");
    panel.classList.remove("is-changing");
    void panel.offsetWidth;
    panel.classList.add("is-changing");
    requestAnimationFrame(() => panel.classList.remove("is-changing"));
    document.querySelectorAll(".tool-button").forEach((button) => {
      const active = button.dataset.tool === tool;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    el("cleanupControls").hidden = tool !== "cleanup";
    el("expandControls").hidden = tool !== "expand";
    el("reframeControls").hidden = tool !== "reframe";

    if (tool === "cleanup") {
      el("toolTitle").textContent = "クリーンアップ";
      el("toolDescription").textContent = "消したいものを指でなぞってください。";
      maskCanvas.style.pointerEvents = "auto";
      setStatus("消したい範囲を塗ってください");
    } else if (tool === "expand") {
      el("toolTitle").textContent = "背景を拡張";
      el("toolDescription").textContent = "写真の周囲を広げます。";
      maskCanvas.style.pointerEvents = "none";
      setStatus("拡張量を選んでください");
    } else {
      el("toolTitle").textContent = "リフレーム";
      el("toolDescription").textContent = "2D遠近変形で構図を調整します。";
      maskCanvas.style.pointerEvents = "none";
      state.reframeX = 0;
      state.reframeY = 0;
      el("reframeX").value = "0";
      el("reframeY").value = "0";
      state.reframePerspective = 42;
      el("perspectiveRange").value = "42";
      el("perspectiveValue").textContent = "42";
      el("reframeXValue").textContent = "0";
      el("reframeYValue").textContent = "0";
      setStatus("スライダーで遠近感を調整してください");
    }
    drawStage();
    updateButtons();
  }

  async function decodeFile(file) {
    if (window.createImageBitmap) {
      try {
        return { image: await createImageBitmap(file), bitmap: true };
      } catch (error) {
        // Try the HTMLImageElement fallback for formats not decoded by createImageBitmap.
      }
    }
    const objectUrl = URL.createObjectURL(file);
    try {
      const image = await new Promise((resolve, reject) => {
        const element = new Image();
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error("この画像形式を読み込めませんでした。JPEGまたはPNGをお試しください。"));
        element.src = objectUrl;
      });
      return { image: image, bitmap: false };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function loadPhoto(file) {
    if (!file || state.busy) return;
    if (!file.type || file.type.indexOf("image/") !== 0) {
      alert("画像ファイルを選択してください。");
      return;
    }
    if (file.size > 45 * 1024 * 1024) {
      alert("ファイルサイズが大きすぎます。45MB以下の画像を選択してください。");
      return;
    }

    showBusy("写真を読み込んでいます");
    try {
      const decoded = await decodeFile(file);
      const source = decoded.image;
      const rawWidth = source.width || source.naturalWidth;
      const rawHeight = source.height || source.naturalHeight;
      if (!rawWidth || !rawHeight || rawWidth < 1 || rawHeight < 1) {
        throw new Error("画像のサイズを取得できませんでした。");
      }
      const scale = Math.min(
        1,
        MAX_EDGE / Math.max(rawWidth, rawHeight),
        Math.sqrt(MAX_PIXELS / (rawWidth * rawHeight))
      );
      const width = Math.max(1, Math.round(rawWidth * scale));
      const height = Math.max(1, Math.round(rawHeight * scale));
      const canvas = makeCanvas(width, height);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("この端末では画像編集用のCanvasを利用できません。");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(source, 0, 0, width, height);
      if (decoded.bitmap && typeof source.close === "function") source.close();

      state.base = canvas;
      state.original = cloneCanvas(canvas);
      state.preview = null;
      state.undoStack = [];
      state.redoStack = [];
      state.zoom = 1;
      state.panX = 0;
      state.panY = 0;
      state.fileName = (file.name || "photo").replace(/\.[^.]+$/, "") || "photo";
      el("emptyState").hidden = true;
      el("canvasWrap").hidden = false;
      el("toolPanel").hidden = false;
      document.querySelectorAll(".tool-button").forEach((button) => { button.disabled = false; });
      configureCanvases();
      setZoom(1);
      setTool("cleanup");
      el("canvasWrap").classList.add("is-visible");
      setStatus("読み込み完了 • " + width + " × " + height + " px");
      updateButtons();
    } catch (error) {
      console.error(error);
      alert(error && error.message ? error.message : "写真を読み込めませんでした。別の画像をお試しください。");
    } finally {
      hideBusy();
    }
  }

  function getCanvasPoint(event) {
    const rect = maskCanvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * (maskCanvas.width / rect.width);
    const y = (event.clientY - rect.top) * (maskCanvas.height / rect.height);
    return {
      x: Math.max(0, Math.min(maskCanvas.width, x)),
      y: Math.max(0, Math.min(maskCanvas.height, y))
    };
  }

  function paintSegment(from, to) {
    const rect = maskCanvas.getBoundingClientRect();
    const scaleX = maskCanvas.width / Math.max(1, rect.width);
    const scaleY = maskCanvas.height / Math.max(1, rect.height);
    maskCtx.save();
    maskCtx.strokeStyle = "rgba(30, 153, 255, 0.44)";
    maskCtx.fillStyle = "rgba(30, 153, 255, 0.44)";
    maskCtx.lineCap = "round";
    maskCtx.lineJoin = "round";
    maskCtx.lineWidth = state.brush * (scaleX + scaleY) / 2;
    maskCtx.beginPath();
    maskCtx.moveTo(from.x, from.y);
    maskCtx.lineTo(to.x, to.y);
    maskCtx.stroke();
    maskCtx.beginPath();
    maskCtx.arc(to.x, to.y, maskCtx.lineWidth / 2, 0, Math.PI * 2);
    maskCtx.fill();
    maskCtx.restore();
  }

  function startPaint(event) {
    if (!state.base || state.tool !== "cleanup" || state.busy || state.isPinching || gesturePointers.size > 1 || event.button === 2) return;
    event.preventDefault();
    maskCanvas.setPointerCapture(event.pointerId);
    state.painting = true;
    state.lastPoint = getCanvasPoint(event);
    paintSegment(state.lastPoint, state.lastPoint);
  }

  function movePaint(event) {
    if (state.isPinching || !state.painting || !state.lastPoint) return;
    event.preventDefault();
    const point = getCanvasPoint(event);
    paintSegment(state.lastPoint, point);
    state.lastPoint = point;
  }

  function stopPaint() {
    state.painting = false;
    state.lastPoint = null;
  }

  async function cleanupImage() {
    if (!state.base || state.busy) return;

    showBusy("選択範囲を補完しています");
    await new Promise((resolve) => window.setTimeout(resolve, 0));

    try {
      const width = state.base.width;
      const height = state.base.height;
      const mask = maskCtx.getImageData(0, 0, width, height);
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      let selectedCount = 0;

      for (let y = 0; y < height; y += 1) {
        let offset = (y * width) * 4 + 3;
        for (let x = 0; x < width; x += 1, offset += 4) {
          if (mask.data[offset] > 18) {
            selectedCount += 1;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      if (selectedCount < 10) throw new Error("先に消したい部分を指でなぞってください。");
      if (selectedCount > MAX_CLEANUP_PIXELS) {
        throw new Error("選択範囲が大きすぎます。小さな範囲に分けて実行してください。");
      }

      const padding = 4;
      minX = Math.max(0, minX - padding);
      minY = Math.max(0, minY - padding);
      maxX = Math.min(width - 1, maxX + padding);
      maxY = Math.min(height - 1, maxY + padding);

      const regionWidth = maxX - minX + 1;
      const regionHeight = maxY - minY + 1;
      const regionSize = regionWidth * regionHeight;
      if (regionSize > MAX_CLEANUP_REGION) {
        throw new Error("選択範囲が広すぎます。対象を小さく囲んで数回に分けてください。");
      }

      const context = state.base.getContext("2d", { willReadFrequently: true });
      const source = context.getImageData(minX, minY, regionWidth, regionHeight);
      const output = context.createImageData(regionWidth, regionHeight);
      output.data.set(source.data);

      const coverage = new Uint8Array(regionSize);
      for (let y = 0; y < regionHeight; y += 1) {
        const globalY = minY + y;
        for (let x = 0; x < regionWidth; x += 1) {
          const globalX = minX + x;
          const alpha = mask.data[(globalY * width + globalX) * 4 + 3];
          if (alpha > 18) coverage[y * regionWidth + x] = 255;
        }
      }

      // Dilate the marked mask slightly so the original object's edge is covered.
      const originalCoverage = coverage.slice();
      for (let y = 0; y < regionHeight; y += 1) {
        for (let x = 0; x < regionWidth; x += 1) {
          if (originalCoverage[y * regionWidth + x] === 0) continue;
          for (let dy = -2; dy <= 2; dy += 1) {
            for (let dx = -2; dx <= 2; dx += 1) {
              const distance = Math.abs(dx) + Math.abs(dy);
              if (distance === 0 || distance > 3) continue;
              const nx = x + dx;
              const ny = y + dy;
              if (nx < 0 || nx >= regionWidth || ny < 0 || ny >= regionHeight) continue;
              const index = ny * regionWidth + nx;
              const amount = distance === 1 ? 220 : 145;
              if (coverage[index] < amount) coverage[index] = amount;
            }
          }
        }
      }

      let maskCount = 0;
      for (let i = 0; i < regionSize; i += 1) {
        if (coverage[i] > 0) maskCount += 1;
      }

      const known = new Uint8Array(regionSize);
      known.fill(1);
      let frontier = new Uint32Array(maskCount);
      let cursor = 0;
      for (let i = 0; i < regionSize; i += 1) {
        if (coverage[i] > 0) {
          known[i] = 0;
          frontier[cursor++] = i;
        }
      }

      const pendingBuffer = new Uint32Array(maskCount);
      const completedBuffer = new Uint32Array(maskCount);
      const directions = [
        [-1, 0], [1, 0], [0, -1], [0, 1],
        [-1, -1], [1, -1], [-1, 1], [1, 1]
      ];

      let rounds = 0;
      while (frontier.length > 0 && rounds < MAX_FILL_ROUNDS) {
        let pendingCount = 0;
        let completedCount = 0;

        for (let n = 0; n < frontier.length; n += 1) {
          const pixel = frontier[n];
          const x = pixel % regionWidth;
          const y = Math.floor(pixel / regionWidth);
          let red = 0;
          let green = 0;
          let blue = 0;
          let weightTotal = 0;

          for (let d = 0; d < directions.length; d += 1) {
            const dx = directions[d][0];
            const dy = directions[d][1];
            const nearX = x + dx;
            const nearY = y + dy;
            if (nearX < 0 || nearX >= regionWidth || nearY < 0 || nearY >= regionHeight) continue;

            const nearIndex = nearY * regionWidth + nearX;
            if (known[nearIndex] !== 1) continue;
            const nearOffset = nearIndex * 4;
            let estimateR = output.data[nearOffset];
            let estimateG = output.data[nearOffset + 1];
            let estimateB = output.data[nearOffset + 2];
            let weight = dx !== 0 && dy !== 0 ? 0.5 : 0.75;

            const farX = x + dx * 2;
            const farY = y + dy * 2;
            if (farX >= 0 && farX < regionWidth && farY >= 0 && farY < regionHeight) {
              const farIndex = farY * regionWidth + farX;
              if (known[farIndex] === 1) {
                const farOffset = farIndex * 4;
                estimateR += (output.data[nearOffset] - output.data[farOffset]) * 0.45;
                estimateG += (output.data[nearOffset + 1] - output.data[farOffset + 1]) * 0.45;
                estimateB += (output.data[nearOffset + 2] - output.data[farOffset + 2]) * 0.45;
                const gradient = (
                  Math.abs(output.data[nearOffset] - output.data[farOffset]) +
                  Math.abs(output.data[nearOffset + 1] - output.data[farOffset + 1]) +
                  Math.abs(output.data[nearOffset + 2] - output.data[farOffset + 2])
                ) / 3;
                weight /= 1 + gradient / 100;
              }
            }

            red += estimateR * weight;
            green += estimateG * weight;
            blue += estimateB * weight;
            weightTotal += weight;
          }

          if (weightTotal > 0) {
            const offset = pixel * 4;
            output.data[offset] = Math.max(0, Math.min(255, red / weightTotal));
            output.data[offset + 1] = Math.max(0, Math.min(255, green / weightTotal));
            output.data[offset + 2] = Math.max(0, Math.min(255, blue / weightTotal));
            output.data[offset + 3] = 255;
            completedBuffer[completedCount++] = pixel;
          } else {
            pendingBuffer[pendingCount++] = pixel;
          }
        }

        for (let i = 0; i < completedCount; i += 1) known[completedBuffer[i]] = 1;
        frontier = pendingBuffer.slice(0, pendingCount);
        rounds += 1;
        if (rounds % 6 === 0) await new Promise((resolve) => window.setTimeout(resolve, 0));
        if (completedCount === 0) break;
      }

      if (frontier.length > 0) {
        throw new Error("補完できない領域が残りました。対象をさらに小さく分けてください。");
      }

      // Softly blend the dilated edge to avoid a hard selection boundary.
      for (let i = 0; i < regionSize; i += 1) {
        const amount = coverage[i];
        if (amount === 0) continue;
        const blend = amount / 255;
        const offset = i * 4;
        output.data[offset] = source.data[offset] * (1 - blend) + output.data[offset] * blend;
        output.data[offset + 1] = source.data[offset + 1] * (1 - blend) + output.data[offset + 1] * blend;
        output.data[offset + 2] = source.data[offset + 2] * (1 - blend) + output.data[offset + 2] * blend;
      }

      pushUndo();
      context.putImageData(output, minX, minY);
      clearMask();
      drawStage();
      setStatus("補完しました • 仕上がりを確認してください");
    } catch (error) {
      console.error(error);
      alert(error && error.message ? error.message : "画像処理に失敗しました。");
    } finally {
      hideBusy();
    }
  }

  function expandImage(factor, mode) {
    const source = state.base;
    const width = source.width;
    const height = source.height;
    const scale = Math.min(
      factor,
      2560 / Math.max(width, height),
      Math.sqrt(4200000 / (width * height))
    );
    const outputWidth = Math.max(width, Math.round(width * scale));
    const outputHeight = Math.max(height, Math.round(height * scale));
    const output = makeCanvas(outputWidth, outputHeight);
    const context = output.getContext("2d");
    if (!context) throw new Error("背景拡張用Canvasを作成できませんでした。");
    const left = Math.round((outputWidth - width) / 2);
    const top = Math.round((outputHeight - height) / 2);

    context.fillStyle = "#17181c";
    context.fillRect(0, 0, outputWidth, outputHeight);
    context.save();
    context.filter = "blur(26px)";
    context.drawImage(source, 0, 0, outputWidth, outputHeight);
    context.restore();

    if (mode === "mirror") {
      for (let row = -1; row <= 1; row += 1) {
        for (let column = -1; column <= 1; column += 1) {
          if (row === 0 && column === 0) continue;
          const flipX = column !== 0;
          const flipY = row !== 0;
          const tileX = left + column * width;
          const tileY = top + row * height;
          context.save();
          context.translate(tileX + (flipX ? width : 0), tileY + (flipY ? height : 0));
          context.scale(flipX ? -1 : 1, flipY ? -1 : 1);
          context.drawImage(source, 0, 0);
          context.restore();
        }
      }
    }

    context.drawImage(source, left, top, width, height);
    return output;
  }

  function affineForTriangle(sourcePoints, targetPoints) {
    const x1 = sourcePoints[0].x;
    const y1 = sourcePoints[0].y;
    const x2 = sourcePoints[1].x;
    const y2 = sourcePoints[1].y;
    const x3 = sourcePoints[2].x;
    const y3 = sourcePoints[2].y;
    const u1 = targetPoints[0].x;
    const v1 = targetPoints[0].y;
    const u2 = targetPoints[1].x;
    const v2 = targetPoints[1].y;
    const u3 = targetPoints[2].x;
    const v3 = targetPoints[2].y;
    const determinant = x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2);
    if (Math.abs(determinant) < 0.000001) return null;

    const a = (u1 * (y2 - y3) + u2 * (y3 - y1) + u3 * (y1 - y2)) / determinant;
    const b = (u1 * (x3 - x2) + u2 * (x1 - x3) + u3 * (x2 - x1)) / determinant;
    const c = (u1 * (x2 * y3 - x3 * y2) + u2 * (x3 * y1 - x1 * y3) + u3 * (x1 * y2 - x2 * y1)) / determinant;
    const d = (v1 * (y2 - y3) + v2 * (y3 - y1) + v3 * (y1 - y2)) / determinant;
    const e = (v1 * (x3 - x2) + v2 * (x1 - x3) + v3 * (x2 - x1)) / determinant;
    const f = (v1 * (x2 * y3 - x3 * y2) + v2 * (x3 * y1 - x1 * y3) + v3 * (x1 * y2 - x2 * y1)) / determinant;
    return [a, d, b, e, c, f];
  }

  function drawWarpedTriangle(context, source, sourcePoints, targetPoints) {
    const transform = affineForTriangle(sourcePoints, targetPoints);
    if (!transform) return;
    context.save();
    context.beginPath();
    context.moveTo(targetPoints[0].x, targetPoints[0].y);
    context.lineTo(targetPoints[1].x, targetPoints[1].y);
    context.lineTo(targetPoints[2].x, targetPoints[2].y);
    context.closePath();
    context.clip();
    context.transform(transform[0], transform[1], transform[2], transform[3], transform[4], transform[5]);
    context.drawImage(source, 0, 0);
    context.restore();
  }

  function interpolateQuad(quad, u, v) {
    const a = (1 - u) * (1 - v);
    const b = u * (1 - v);
    const c = u * v;
    const d = (1 - u) * v;
    return {
      x: quad[0].x * a + quad[1].x * b + quad[2].x * c + quad[3].x * d,
      y: quad[0].y * a + quad[1].y * b + quad[2].y * c + quad[3].y * d
    };
  }

  function createReframePreview(source, horizontal, vertical, perspective) {
    const width = source.width;
    const height = source.height;
    const output = makeCanvas(width, height);
    const context = output.getContext("2d");
    if (!context) throw new Error("リフレーム用Canvasを作成できませんでした。");

    context.save();
    context.filter = "blur(20px)";
    context.drawImage(source, -20, -20, width + 40, height + 40);
    context.restore();

    const strength = Math.max(0, Math.min(100, Number(perspective))) / 100;
    const topInset = width * (0.045 + strength * 0.12);
    const bottomInset = width * (0.045 - strength * 0.015);
    const verticalInset = height * 0.045;
    const shiftX = width * 0.035 * horizontal / 100;
    const shiftY = height * 0.035 * vertical / 100;
    const quad = [
      { x: topInset + shiftX, y: verticalInset + shiftY },
      { x: width - topInset + shiftX, y: verticalInset - shiftY },
      { x: width - bottomInset - shiftX, y: height - verticalInset - shiftY },
      { x: bottomInset - shiftX, y: height - verticalInset + shiftY }
    ];

    const divisions = 8;
    for (let row = 0; row < divisions; row += 1) {
      const v0 = row / divisions;
      const v1 = (row + 1) / divisions;
      for (let column = 0; column < divisions; column += 1) {
        const u0 = column / divisions;
        const u1 = (column + 1) / divisions;

        const s00 = { x: u0 * width, y: v0 * height };
        const s10 = { x: u1 * width, y: v0 * height };
        const s11 = { x: u1 * width, y: v1 * height };
        const s01 = { x: u0 * width, y: v1 * height };
        const t00 = interpolateQuad(quad, u0, v0);
        const t10 = interpolateQuad(quad, u1, v0);
        const t11 = interpolateQuad(quad, u1, v1);
        const t01 = interpolateQuad(quad, u0, v1);

        drawWarpedTriangle(context, source, [s00, s10, s11], [t00, t10, t11]);
        drawWarpedTriangle(context, source, [s00, s11, s01], [t00, t11, t01]);
      }
    }
    return output;
  }

  let previewFrame = 0;
  function updateReframePreview() {
    if (!state.base || state.tool !== "reframe" || state.busy) return;
    if (previewFrame) cancelAnimationFrame(previewFrame);
    const token = ++state.previewToken;
    state.preview = null;
    updateButtons();
    previewFrame = requestAnimationFrame(() => {
      previewFrame = 0;
      if (token !== state.previewToken || state.tool !== "reframe" || state.busy) return;
      try {
        const scale = Math.min(1, 1000 / Math.max(state.base.width, state.base.height));
        const width = Math.max(1, Math.round(state.base.width * scale));
        const height = Math.max(1, Math.round(state.base.height * scale));
        const previewSource = makeCanvas(width, height);
        const previewContext = previewSource.getContext("2d");
        if (!previewContext) throw new Error("プレビューを作成できませんでした。");
        previewContext.imageSmoothingEnabled = true;
        previewContext.imageSmoothingQuality = "high";
        previewContext.drawImage(state.base, 0, 0, width, height);
        state.preview = createReframePreview(
          previewSource,
          state.reframeX,
          state.reframeY,
          state.reframePerspective
        );
        if (token !== state.previewToken) return;
        drawStage();
        updateButtons();
      } catch (error) {
        console.error(error);
        state.preview = null;
        drawStage();
        updateButtons();
        setStatus("プレビューを作成できませんでした");
      }
    });
  }

  function applyExpand() {
    if (!state.base || state.busy) return;
    showBusy("背景を拡張しています");
    window.setTimeout(() => {
      try {
        const expanded = expandImage(state.expandFactor, state.expandMode);
        pushUndo();
        state.base = expanded;
        state.preview = null;
        configureCanvases();
        setStatus("拡張を適用しました • " + expanded.width + " × " + expanded.height + " px");
      } catch (error) {
        console.error(error);
        alert("背景の拡張に失敗しました。");
      } finally {
        hideBusy();
      }
    }, 35);
  }

  async function applyReframe() {
    if (!state.base || !state.preview || state.busy) return;
    showBusy("リフレームを適用しています");
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    try {
      // Recompute from the original working canvas so the exported image keeps its full editing resolution.
      const transformed = createReframePreview(
        state.base,
        state.reframeX,
        state.reframeY,
        state.reframePerspective
      );
      pushUndo();
      state.base = transformed;
      state.preview = null;
      configureCanvases();

      state.reframeX = 0;
      state.reframeY = 0;
      state.reframePerspective = 42;
      el("reframeX").value = "0";
      el("reframeY").value = "0";
      el("perspectiveRange").value = "42";
      el("reframeXValue").textContent = "0";
      el("reframeYValue").textContent = "0";
      el("perspectiveValue").textContent = "42";
      setStatus("リフレームを適用しました");
    } catch (error) {
      console.error(error);
      alert(error && error.message ? error.message : "リフレームに失敗しました。");
    } finally {
      hideBusy();
    }
  }

  function cancelReframe() {
    if (!state.base) return;
    state.preview = null;
    state.reframeX = 0;
    state.reframeY = 0;
    state.reframePerspective = 42;
    el("perspectiveRange").value = "42";
    el("perspectiveValue").textContent = "42";
    el("reframeX").value = "0";
    el("reframeY").value = "0";
    el("reframeXValue").textContent = "0";
    el("reframeYValue").textContent = "0";
    drawStage();
    updateButtons();
    setStatus("リフレームを取り消しました");
  }

  function resetPhoto() {
    if (!state.base || !state.original || state.busy) return;
    if (!confirm("最初に読み込んだ状態に戻しますか？")) return;
    pushUndo();
    state.base = cloneCanvas(state.original);
    state.preview = null;
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;
    state.undoStack = [];
    state.redoStack = [];
    clearMask();
    configureCanvases();
    updateButtons();
    setStatus("最初の状態に戻しました");
  }

  async function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => {
      if (canvas.toBlob) {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("画像データを作成できませんでした。"));
        }, "image/jpeg", 0.92);
      } else {
        try {
          const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
          fetch(dataUrl).then((response) => response.blob()).then(resolve).catch(reject);
        } catch (error) {
          reject(error);
        }
      }
    });
  }

  async function exportPhoto() {
    if (!state.base || state.busy) return;
    showBusy("書き出しています");
    try {
      const blob = await canvasToBlob(state.base);
      const filename = state.fileName + "-edited.jpg";
      const file = new File([blob], filename, { type: "image/jpeg" });
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: "Photo Studio" });
          setStatus("共有メニューを開きました");
        } catch (error) {
          if (error && error.name === "AbortError") {
            setStatus("書き出しをキャンセルしました");
          } else {
            downloadBlob(blob, filename);
          }
        }
      } else {
        downloadBlob(blob, filename);
      }
    } catch (error) {
      console.error(error);
      alert(error && error.message ? error.message : "書き出しに失敗しました。");
    } finally {
      hideBusy();
    }
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    setStatus("画像を書き出しました");
  }

  function showHelp() {
    alert(
      "Photo Studio\n\n" +
      "1. 写真を選択します。\n" +
      "2. 下部から編集ツールを選びます。\n" +
      "3. 編集後に「書き出す」を押します。\n\n" +
      "写真は端末内で処理され、外部へ送信されません。\n" +
      "クリーンアップは周辺画素の補間、拡張はぼかしによる延長、リフレームは2D遠近変形です。生成AIによる完全な背景再生成・3D視点変更ではありません。"
    );
  }

  function registerOfflineSupport() {
    if (!("serviceWorker" in navigator) || location.protocol !== "https:") {
      setStatus("PWAのオフライン機能にはHTTPS接続が必要です");
      return;
    }
    navigator.serviceWorker.register("./sw.js")
      .then(() => navigator.serviceWorker.ready)
      .then(() => {
        setStatus("アプリ本体の保存完了 • オフライン対応");
        if (navigator.storage && navigator.storage.persist) {
          navigator.storage.persist().catch(() => false);
        }
      })
      .catch((error) => {
        console.error("Service Worker registration failed:", error);
        setStatus("オフライン保存に失敗しました。ページを再読み込みしてください");
      });
  }

  el("chooseButton").addEventListener("click", () => el("fileInput").click());
  el("fileInput").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    await loadPhoto(file);
    event.target.value = "";
  });
  el("helpButton").addEventListener("click", showHelp);
  el("undoButton").addEventListener("click", undo);
  el("redoButton").addEventListener("click", redo);
  el("resetButton").addEventListener("click", resetPhoto);
  el("exportButton").addEventListener("click", exportPhoto);
  el("zoomOutButton").addEventListener("click", () => setZoom(state.zoom - 0.25));
  el("zoomInButton").addEventListener("click", () => setZoom(state.zoom + 0.25));
  el("zoomFitButton").addEventListener("click", () => setZoom(1));

  const stage = el("stage");
  stage.addEventListener("pointerdown", gesturePointerDown, true);
  stage.addEventListener("pointermove", gesturePointerMove, true);
  stage.addEventListener("pointerup", gesturePointerEnd);
  stage.addEventListener("pointercancel", gesturePointerEnd);
  stage.addEventListener("pointerdown", beginPan);
  stage.addEventListener("pointermove", movePan);
  stage.addEventListener("pointerup", endPan);
  stage.addEventListener("pointercancel", endPan);
  stage.addEventListener("lostpointercapture", endPan);

  const compareButton = el("compareButton");
  compareButton.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    try { compareButton.setPointerCapture(event.pointerId); } catch (error) { /* Optional pointer capture. */ }
    showOriginalComparison();
  });
  compareButton.addEventListener("pointerup", hideOriginalComparison);
  compareButton.addEventListener("pointercancel", hideOriginalComparison);
  compareButton.addEventListener("lostpointercapture", hideOriginalComparison);
  compareButton.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse") hideOriginalComparison();
  });

  document.querySelectorAll(".tool-button").forEach((button) => {
    button.addEventListener("click", () => setTool(button.dataset.tool));
  });

  el("brushRange").addEventListener("input", (event) => {
    state.brush = Number(event.target.value);
    el("brushValue").textContent = String(state.brush);
  });
  el("clearMaskButton").addEventListener("click", () => {
    clearMask();
    setStatus("選択範囲を消去しました");
  });
  el("applyCleanupButton").addEventListener("click", cleanupImage);

  document.querySelectorAll(".choice-button[data-expand]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".choice-button[data-expand]").forEach((item) => item.classList.remove("selected"));
      button.classList.add("selected");
      state.expandFactor = Number(button.dataset.expand);
    });
  });
  document.querySelectorAll(".choice-button[data-expand-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".choice-button[data-expand-mode]").forEach((item) => item.classList.remove("selected"));
      button.classList.add("selected");
      state.expandMode = button.dataset.expandMode;
    });
  });
  el("applyExpandButton").addEventListener("click", applyExpand);

  el("reframeX").addEventListener("input", (event) => {
    state.reframeX = Number(event.target.value);
    el("reframeXValue").textContent = String(state.reframeX);
    updateReframePreview();
  });
  el("reframeY").addEventListener("input", (event) => {
    state.reframeY = Number(event.target.value);
    el("reframeYValue").textContent = String(state.reframeY);
    updateReframePreview();
  });
  el("perspectiveRange").addEventListener("input", (event) => {
    state.reframePerspective = Number(event.target.value);
    el("perspectiveValue").textContent = String(state.reframePerspective);
    updateReframePreview();
  });
  el("applyReframeButton").addEventListener("click", applyReframe);
  el("cancelReframeButton").addEventListener("click", cancelReframe);

  maskCanvas.addEventListener("pointerdown", startPaint);
  maskCanvas.addEventListener("pointermove", movePaint);
  maskCanvas.addEventListener("pointerup", stopPaint);
  maskCanvas.addEventListener("pointercancel", stopPaint);
  maskCanvas.addEventListener("lostpointercapture", stopPaint);

  window.addEventListener("resize", updateCanvasLayout);
  window.addEventListener("orientationchange", () => window.setTimeout(updateCanvasLayout, 120));
  window.addEventListener("keydown", (event) => {
    const tag = event.target && event.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || event.target.isContentEditable) return;
    const command = event.metaKey || event.ctrlKey;
    if (command && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    } else if (command && event.key.toLowerCase() === "y") {
      event.preventDefault();
      redo();
    } else if (event.key === "Escape" && state.tool === "reframe") {
      cancelReframe();
    } else if (event.key === "+" || event.key === "=") {
      setZoom(state.zoom + .25);
    } else if (event.key === "-") {
      setZoom(state.zoom - .25);
    }
  });
  window.addEventListener("online", () => setStatus("オンライン • 編集は引き続き端末内で行います"));
  window.addEventListener("offline", () => setStatus("オフライン • 保存済みのアプリを利用中"));

  updateButtons();
  registerOfflineSupport();
})();