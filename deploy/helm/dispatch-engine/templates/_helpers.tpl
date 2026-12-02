{{- define "de.fullname" -}}
{{- printf "%s-%s" .Release.Name .Chart.Name | trunc 50 | trimSuffix "-" -}}
{{- end -}}

{{- define "de.labels" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{- end -}}

{{/* Selector labels for one component: (dict "root" $ "component" "api") */}}
{{- define "de.selector" -}}
app.kubernetes.io/name: {{ .root.Chart.Name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{- define "de.image" -}}
{{- printf "%s/%s:%s" .root.Values.image.repository .component (default .root.Chart.AppVersion .root.Values.image.tag) -}}
{{- end -}}

{{- define "de.providerUrl" -}}
{{- if .Values.config.providerUrl -}}
{{- .Values.config.providerUrl -}}
{{- else -}}
{{- printf "http://%s-fake-provider:%v" (include "de.fullname" .) .Values.fakeProvider.port -}}
{{- end -}}
{{- end -}}

{{/* Pod-level hardening shared by every workload. */}}
{{- define "de.podSecurity" -}}
automountServiceAccountToken: false
securityContext:
  runAsNonRoot: true
  runAsUser: 65532
  runAsGroup: 65532
  seccompProfile:
    type: RuntimeDefault
{{- end -}}

{{- define "de.containerSecurity" -}}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities:
    drop: [ALL]
{{- end -}}

{{/* Connection strings from the existing Secret, settings from the ConfigMap. */}}
{{- define "de.env" -}}
envFrom:
  - configMapRef:
      name: {{ include "de.fullname" . }}
env:
  - name: DATABASE_URL
    valueFrom:
      secretKeyRef: { name: {{ .Values.existingSecret }}, key: DATABASE_URL }
  - name: RABBITMQ_URL
    valueFrom:
      secretKeyRef: { name: {{ .Values.existingSecret }}, key: RABBITMQ_URL }
{{- end -}}

{{/* Spread replicas across nodes and zones when the cluster has them. */}}
{{- define "de.spread" -}}
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: ScheduleAnyway
    labelSelector:
      matchLabels:
        {{- include "de.selector" . | nindent 8 }}
{{- end -}}
