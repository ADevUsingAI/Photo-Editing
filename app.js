(() => {
  "use strict";

  const MAX_EDGE = 1680;
  const MAX_PIXELS = 2400000;
  const MAX_CLEANUP_PIXELS = 150000;
  const MAX_FILL_ROUNDS = 72;

  const el = (id) => document.getElementById(id);
  const photoCanvas = el("photoCanvas");
  const maskCanvas = el("maskCanvas");
  const photoCtx = photoCanvas.getContext("2d", { willReadFrequently: true });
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
    reframeX: 0,
    reframeY: 0,
    undoStack: [],
    redoStack: [],
    busy: false,
    fileName: "photo"
  };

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
    const availableWidth = Math.max(1, stage.clientWidth - 20);
    const availableHeight = Math.max(1, stage.clientHeight - 20);
    const scale = Math.min(availableWidth / state.base.width, availableHeight / state.base.height);
    const cssWidth = Math.max(1, Math.floor(state.base.width * scale));
    const cssHeight = Math.max(1, Math.floor(state.base.height * scale));
    [photoCanvas, maskCanvas].forEach((canvas) => {
      canvas.style.width = cssWidth + "px";
      canvas.style.height = cssHeight + "px";
    });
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

  function setTool(tool) {
    if (!state.base || state.busy) return;
    state.tool = tool;
    state.preview = null;
    clearMask();
    document.querySelectorAll(".tool-button").forEach((button) => {
      button.classList.toggle("active", button.dataset.tool === tool);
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
      el("toolDescription").textContent = "遠近感を調整して構図を変えます。";
      maskCanvas.style.pointerEvents = "none";
      state.reframeX = 0;
      state.reframeY = 0;
      el("reframeX").value = "0";
      el("reframeY").value = "0";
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
      state.fileName = (file.name || "photo").replace(/.[^.]+$/, "") || "photo";
      el("emptyState").hidden = true;
      el("canvasWrap").hidden = false;
      el("toolPanel").hidden = false;
      document.querySelectorAll(".tool-button").forEach((button) => { button.disabled = false; });
      configureCanvases();
      setTool("cleanup");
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
    if (!state.base || state.tool !== "cleanup" || state.busy || event.button === 2) return;
    event.preventDefault();
    maskCanvas.setPointerCapture(event.pointerId);
    state.painting = true;
    state.lastPoint = getCanvasPoint(event);
    paintSegment(state.lastPoint, state.lastPoint);
  }

  function movePaint(event) {
    if (!state.painting || !state.lastPoint) return;
    event.preventDefault();
    const point = getCanvasPoint(event);
    paintSegment(state.lastPoint, point);
    state.lastPoint = point;
  }

  function stopPaint() {
    state.painting = false;
    state.lastPoint = null;
  }

  function cleanupImage() {
    if (!state.base || state.busy) return;
    const width = state.base.width;
    const height = state.base.height;
    const mask = maskCtx.getImageData(0, 0, width, height);
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let maskCount = 0;

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (mask.data[(y * width + x) * 4 + 3] > 18) {
          maskCount += 1;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maskCount < 12) {
      setStatus("先に消したい部分を指でなぞってください");
      return;
    }
    if (maskCount > MAX_CLEANUP_PIXELS) {
      alert("選択範囲が大きすぎます。小さな範囲に分けて実行してください。");
      return;
    }

    showBusy("選択範囲を補完しています");
    window.setTimeout(() => {
      try {
        const context = state.base.getContext("2d", { willReadFrequently: true });
        const source = context.getImageData(0, 0, width, height);
        const output = context.createImageData(width, height);
        output.data.set(source.data);
        const total = width * height;
        const known = new Uint8Array(total);
        known.fill(1);

        const indices = new Int32Array(maskCount);
        let position = 0;
        for (let y = minY; y <= maxY; y += 1) {
          for (let x = minX; x <= maxX; x += 1) {
            const pixel = y * width + x;
            if (mask.data[pixel * 4 + 3] > 18) {
              indices[position++] = pixel;
              known[pixel] = 0;
            }
          }
        }

        const directions = [
          [-1, 0, 1], [1, 0, 1], [0, -1, 1], [0, 1, 1],
          [-1, -1, 0.707], [1, -1, 0.707], [-1, 1, 0.707], [1, 1, 0.707]
        ];
        let frontier = indices;
        let filledTotal = 0;
        let rounds = 0;

        while (frontier.length > 0 && rounds < MAX_FILL_ROUNDS) {
          rounds += 1;
          const next = new Int32Array(frontier.length);
          const pending = new Int32Array(frontier.length);
          let nextCount = 0;
          let pendingCount = 0;

          for (let n = 0; n < frontier.length; n += 1) {
            const pixel = frontier[n];
            const x = pixel % width;
            const y = Math.floor(pixel / width);
            let red = 0;
            let green = 0;
            let blue = 0;
            let weight = 0;

            for (let d = 0; d < directions.length; d += 1) {
              const dx = directions[d][0];
              const dy = directions[d][1];
              const nx = x + dx;
              const ny = y + dy;
              if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
              const neighbour = ny * width + nx;
              if (known[neighbour] !== 1) continue;
              const w = directions[d][2];
              const offset = neighbour * 4;
              red += output.data[offset] * w;
              green += output.data[offset + 1] * w;
              blue += output.data[offset + 2] * w;
              weight += w;
            }

            if (weight > 0) {
              const offset = pixel * 4;
              output.data[offset] = red / weight;
              output.data[offset + 1] = green / weight;
              output.data[offset + 2] = blue / weight;
              output.data[offset + 3] = 255;
              next[nextCount++] = pixel;
            } else {
              pending[pendingCount++] = pixel;
            }
          }

          for (let n = 0; n < nextCount; n += 1) known[next[n]] = 1;
          filledTotal += nextCount;
          if (nextCount === 0) break;
          frontier = pending.slice(0, pendingCount);
        }

        for (let n = 0; n < indices.length; n += 1) {
          const pixel = indices[n];
          const offset = pixel * 4;
          const blend = Math.min(1, mask.data[offset + 3] / 72);
          output.data[offset] = source.data[offset] * (1 - blend) + output.data[offset] * blend;
          output.data[offset + 1] = source.data[offset + 1] * (1 - blend) + output.data[offset + 1] * blend;
          output.data[offset + 2] = source.data[offset + 2] * (1 - blend) + output.data[offset + 2] * blend;
        }

        if (filledTotal === 0) {
          throw new Error("選択範囲を補完できませんでした。範囲を小さくしてお試しください。");
        }
        pushUndo();
        context.putImageData(output, 0, 0);
        clearMask();
        drawStage();
        setStatus("補完しました • 必要に応じてブラシで細部を調整してください");
      } catch (error) {
        console.error(error);
        alert(error && error.message ? error.message : "画像処理に失敗しました。");
      } finally {
        hideBusy();
      }
    }, 35);
  }

  function expandImage(factor) {
    const source = state.base;
    const width = source.width;
    const height = source.height;
    const outputWidth = Math.min(2048, Math.round(width * factor));
    const outputHeight = Math.min(2048, Math.round(height * factor));
    const fit = Math.min(1, 2048 / Math.max(outputWidth, outputHeight));
    const finalWidth = Math.max(width, Math.round(outputWidth * fit));
    const finalHeight = Math.max(height, Math.round(outputHeight * fit));
    const output = makeCanvas(finalWidth, finalHeight);
    const context = output.getContext("2d");
    const left = Math.round((finalWidth - width) / 2);
    const top = Math.round((finalHeight - height) / 2);

    context.fillStyle = "#17181c";
    context.fillRect(0, 0, finalWidth, finalHeight);
    context.save();
    context.filter = "blur(22px)";
    context.globalAlpha = 0.95;
    context.drawImage(source, -left - 24, -top - 24, finalWidth + 48, finalHeight + 48);
    context.restore();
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

  function createReframePreview(source, horizontal, vertical) {
    const width = source.width;
    const height = source.height;
    const output = makeCanvas(width, height);
    const context = output.getContext("2d");
    context.save();
    context.filter = "blur(18px)";
    context.drawImage(source, -18, -18, width + 36, height + 36);
    context.restore();

    const hx = horizontal / 100;
    const vy = vertical / 100;
    const insetX = width * 0.075;
    const insetY = height * 0.075;
    const moveX = width * 0.045 * hx;
    const moveY = height * 0.045 * vy;
    const target = [
      { x: insetX + moveX, y: insetY + moveY },
      { x: width - insetX + moveX, y: insetY - moveY },
      { x: width - insetX - moveX, y: height - insetY - moveY },
      { x: insetX - moveX, y: height - insetY + moveY }
    ];
    const sourcePoints = [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height }
    ];
    drawWarpedTriangle(context, source, [sourcePoints[0], sourcePoints[1], sourcePoints[2]], [target[0], target[1], target[2]]);
    drawWarpedTriangle(context, source, [sourcePoints[0], sourcePoints[2], sourcePoints[3]], [target[0], target[2], target[3]]);
    return output;
  }

  let previewFrame = 0;
  function updateReframePreview() {
    if (!state.base || state.tool !== "reframe" || state.busy) return;
    if (previewFrame) cancelAnimationFrame(previewFrame);
    previewFrame = requestAnimationFrame(() => {
      previewFrame = 0;
      try {
        state.preview = createReframePreview(state.base, state.reframeX, state.reframeY);
        drawStage();
      } catch (error) {
        console.error(error);
        setStatus("プレビューを作成できませんでした");
      }
    });
  }

  function applyExpand() {
    if (!state.base || state.busy) return;
    showBusy("背景を拡張しています");
    window.setTimeout(() => {
      try {
        const expanded = expandImage(state.expandFactor);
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

  function applyReframe() {
    if (!state.base || !state.preview || state.busy) return;
    pushUndo();
    state.base = state.preview;
    state.preview = null;
    configureCanvases();
    el("reframeX").value = "0";
    el("reframeY").value = "0";
    state.reframeX = 0;
    state.reframeY = 0;
    el("reframeXValue").textContent = "0";
    el("reframeYValue").textContent = "0";
    setStatus("リフレームを適用しました");
  }

  function cancelReframe() {
    if (!state.base) return;
    state.preview = null;
    state.reframeX = 0;
    state.reframeY = 0;
    el("reframeX").value = "0";
    el("reframeY").value = "0";
    el("reframeXValue").textContent = "0";
    el("reframeYValue").textContent = "0";
    drawStage();
    setStatus("リフレームを取り消しました");
  }

  function resetPhoto() {
    if (!state.base || !state.original || state.busy) return;
    if (!confirm("最初に読み込んだ状態に戻しますか？")) return;
    pushUndo();
    state.base = cloneCanvas(state.original);
    state.preview = null;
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

  document.querySelectorAll(".choice-button").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".choice-button").forEach((item) => item.classList.remove("selected"));
      button.classList.add("selected");
      state.expandFactor = Number(button.dataset.expand);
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
  el("applyReframeButton").addEventListener("click", applyReframe);
  el("cancelReframeButton").addEventListener("click", cancelReframe);

  maskCanvas.addEventListener("pointerdown", startPaint);
  maskCanvas.addEventListener("pointermove", movePaint);
  maskCanvas.addEventListener("pointerup", stopPaint);
  maskCanvas.addEventListener("pointercancel", stopPaint);
  maskCanvas.addEventListener("lostpointercapture", stopPaint);

  window.addEventListener("resize", updateCanvasLayout);
  window.addEventListener("online", () => setStatus("オンライン • 編集は引き続き端末内で行います"));
  window.addEventListener("offline", () => setStatus("オフライン • 保存済みのアプリを利用中"));

  updateButtons();
  registerOfflineSupport();
})();